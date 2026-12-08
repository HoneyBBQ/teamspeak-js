import { once } from "node:events";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  ServerExtension,
  ServerFamily,
  asChannelID,
  type CommandRequest,
} from "@honeybbq/teamspeak";
import {
  S3CommandName,
  S3Files,
  S3TransferError,
  downloadS3FileData,
  uploadS3FileData,
  type S3CapableClient,
} from "@honeybbq/teamspeak/file/s3";

const CID = asChannelID(1n);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {});
  }
});

async function startHttpServer(
  handler: RequestListener,
): Promise<{ readonly url: string; readonly port: number; readonly server: Server }> {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    const closed = once(server, "close");
    server.close();
    await closed;
  });
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, port, server };
}

function makePresigningClient(signedUrl: string): S3CapableClient {
  return {
    serverCapabilities: {
      family: ServerFamily.TS6,
      version: "6.0.0-beta14",
      extensions: [ServerExtension.S3],
    },
    async send(request: CommandRequest): Promise<Array<Record<string, string>>> {
      if (request.command === S3CommandName.GetPresignedURL) {
        return [{ key: "/secret.bin", url: signedUrl }];
      }
      if (request.command === S3CommandName.UploadDoneNotification) {
        return [{ success: "1" }];
      }
      return [];
    },
  };
}

describe("S3 presigned egress security seam", () => {
  it("refuses plaintext http:// presigned URLs unless allowInsecureHttp is set, with zero network requests and zero URL leak", async () => {
    let storageHits = 0;
    const storage = await startHttpServer((req, res) => {
      storageHits++;
      req.resume();
      res.statusCode = 200;
      res.end("ok");
    });

    const presigned = `${storage.url}/bucket/obj?X-Amz-Signature=supersecretvalue`;
    const s3 = new S3Files(makePresigningClient(presigned));

    const uploadErr = await s3.upload(CID, "/secret.bin", new TextEncoder().encode("payload")).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(uploadErr).toBeInstanceOf(S3TransferError);
    expect((uploadErr as Error).message).not.toContain("supersecretvalue");

    const downloadErr = await s3.download(CID, "/secret.bin").then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(downloadErr).toBeInstanceOf(S3TransferError);
    expect((downloadErr as Error).message).not.toContain("supersecretvalue");

    expect(storageHits).toBe(0);
  });

  it("refuses non-HTTP schemes (file:///etc/passwd, data:text/plain,hi) even when allowInsecureHttp is true", async () => {
    let fetchCalls = 0;
    const spyFetch: typeof globalThis.fetch = async () => {
      fetchCalls++;
      return new Response("should never run", { status: 200 });
    };

    for (const maliciousUrl of ["file:///etc/passwd", "data:text/plain,hi"]) {
      const s3 = new S3Files(makePresigningClient(maliciousUrl), {
        allowInsecureHttp: true,
        fetch: spyFetch,
      });

      await expect(
        s3.upload(CID, "/secret.bin", new TextEncoder().encode("x")),
      ).rejects.toBeInstanceOf(S3TransferError);
      await expect(s3.download(CID, "/secret.bin")).rejects.toBeInstanceOf(S3TransferError);

      await expect(
        uploadS3FileData(
          { channelID: CID, path: "/secret.bin", size: 1n, url: maliciousUrl },
          new Uint8Array([1]),
          { allowInsecureHttp: true, fetch: spyFetch },
        ),
      ).rejects.toBeInstanceOf(S3TransferError);
      await expect(
        downloadS3FileData(
          { channelID: CID, path: "/secret.bin", url: maliciousUrl },
          new WritableStream<Uint8Array>(),
          { allowInsecureHttp: true, fetch: spyFetch },
        ),
      ).rejects.toBeInstanceOf(S3TransferError);
    }

    expect(fetchCalls).toBe(0);
  });

  it("refuses 302 redirects (metadata SSRF and local second-hop) with S3TransferError and 0 second-hop requests", async () => {
    let secondHopHits = 0;
    const metadataTarget = await startHttpServer((req, res) => {
      secondHopHits++;
      req.resume();
      res.statusCode = 200;
      res.end("ami-secret-credentials");
    });

    let redirectHits = 0;
    const redirector = await startHttpServer((req, res) => {
      redirectHits++;
      req.resume();
      const target =
        req.url === "/imds"
          ? "http://169.254.254.254/latest/meta-data/"
          : `${metadataTarget.url}/latest/meta-data/`;
      res.statusCode = 302;
      res.setHeader("location", target);
      res.end();
    });

    // 1. Real globalThis.fetch against 302 -> http://169.254.254.254/latest/meta-data/
    const imdsS3 = new S3Files(makePresigningClient(`${redirector.url}/imds`), {
      allowInsecureHttp: true,
    });
    await expect(imdsS3.download(CID, "/secret.bin")).rejects.toBeInstanceOf(S3TransferError);
    await expect(
      imdsS3.upload(CID, "/secret.bin", new TextEncoder().encode("abc")),
    ).rejects.toBeInstanceOf(S3TransferError);

    // 2. Real globalThis.fetch against 302 -> reachable local HTTP server (proves 0 second-hop requests)
    const localRedirectS3 = new S3Files(makePresigningClient(`${redirector.url}/local`), {
      allowInsecureHttp: true,
    });
    await expect(localRedirectS3.download(CID, "/secret.bin")).rejects.toBeInstanceOf(
      S3TransferError,
    );
    await expect(
      localRedirectS3.upload(CID, "/secret.bin", new TextEncoder().encode("abc")),
    ).rejects.toBeInstanceOf(S3TransferError);

    // 3. Defense-in-depth: custom fetch returning a raw 302 response directly (ignoring redirect: "error")
    const raw302Fetch: typeof globalThis.fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.254.254/latest/meta-data/" },
      });
    const customS3 = new S3Files(makePresigningClient(`${redirector.url}/imds`), {
      allowInsecureHttp: true,
      fetch: raw302Fetch,
    });
    const customErr = await customS3.download(CID, "/secret.bin").then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(customErr).toBeInstanceOf(S3TransferError);
    expect((customErr as S3TransferError).status).toBe(302);

    expect(redirectHits).toBe(4);
    expect(secondHopHits).toBe(0);
  });

  it("enforces credentials: 'omit' and redirect: 'error' on every storage request", async () => {
    const storage = await startHttpServer((req, res) => {
      req.resume();
      res.statusCode = 200;
      res.setHeader("etag", '"abc123"');
      res.end("stored-bytes");
    });

    const observedInits: Array<{
      readonly method: string | undefined;
      readonly credentials: RequestInit["credentials"];
      readonly redirect: RequestInit["redirect"];
    }> = [];

    const spyingFetch: typeof globalThis.fetch = async (input, init) => {
      observedInits.push({
        method: init?.method ?? "GET",
        credentials: init?.credentials,
        redirect: init?.redirect,
      });
      return globalThis.fetch(input, init);
    };

    const s3 = new S3Files(makePresigningClient(`${storage.url}/obj`), {
      allowInsecureHttp: true,
      fetch: spyingFetch,
    });

    await s3.upload(CID, "/secret.bin", new TextEncoder().encode("stored-bytes"));
    const downloaded = await s3.download(CID, "/secret.bin");

    expect(new TextDecoder().decode(downloaded)).toBe("stored-bytes");
    expect(observedInits).toEqual([
      { method: "PUT", credentials: "omit", redirect: "error" },
      { method: "GET", credentials: "omit", redirect: "error" },
    ]);
  });
});
