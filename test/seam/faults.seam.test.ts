import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import {
  createServer as createNetServer,
  type AddressInfo,
  type Server as NetServer,
} from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asChannelID, getVersion, whoAmI, type CommandRequest } from "@honeybbq/teamspeak";
import {
  FileTransferError,
  downloadFile,
  uploadFile,
  type FileClient,
  type FileTransferDialer,
} from "@honeybbq/teamspeak/file/classic";
import { QueryClient, WebQueryHttpError, webQuery } from "@honeybbq/teamspeak/query";

const CID = asChannelID(1n);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {});
  }
});

describe("Reverse proxy 413, Classic FT 5s ftstop cliff, and resume fault seam", () => {
  it("surfaces WebQueryHttpError(413) on oversized proxy-rejected payloads and keeps QueryClient healthy afterwards", async () => {
    const BODY_LIMIT_BYTES = 32 * 1024;
    let rejectedCount = 0;

    const proxy: HttpServer = createHttpServer((req, res) => {
      let received = 0;
      let rejected = false;
      req.on("data", (chunk: Buffer) => {
        received += chunk.byteLength;
        if (!rejected && received > BODY_LIMIT_BYTES) {
          rejected = true;
          rejectedCount++;
          res.statusCode = 413;
          res.statusMessage = "Payload Too Large";
          res.setHeader("content-type", "text/html");
          res.end("<html><body>413 Request Entity Too Large</body></html>");
          req.resume();
        }
      });
      req.on("end", () => {
        if (rejected) return;
        const name = (req.url ?? "").split("/").pop()?.split("?")[0] ?? "";
        res.setHeader("content-type", "application/json");
        if (name === "version") {
          res.end(
            JSON.stringify({
              body: [{ version: "3.13.8", build: "1", platform: "Linux" }],
              status: { code: 0, message: "ok" },
            }),
          );
          return;
        }
        if (name === "whoami") {
          res.end(
            JSON.stringify({
              body: [{ virtualserver_status: "online", client_id: "1", client_nickname: "admin" }],
              status: { code: 0, message: "ok" },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ body: [], status: { code: 0, message: "ok" } }));
      });
    });

    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    cleanups.push(async () => {
      const closed = once(proxy, "close");
      proxy.close();
      await closed;
    });

    const port = (proxy.address() as AddressInfo).port;
    const client = new QueryClient({
      transport: webQuery({ url: `http://127.0.0.1:${port}`, apiKey: "proxy-key" }),
    });
    cleanups.push(() => client.disconnect());
    await client.connect();

    // Send an oversized snapshot payload (> BODY_LIMIT_BYTES)
    const oversizedErr = await client
      .send({
        command: "serversnapshotdeploy",
        params: [["data", "A".repeat(BODY_LIMIT_BYTES * 2)]],
      })
      .then(
        () => undefined,
        (err: unknown) => err,
      );

    expect(oversizedErr).toBeInstanceOf(WebQueryHttpError);
    expect((oversizedErr as WebQueryHttpError).status).toBe(413);
    expect(rejectedCount).toBe(1);

    // Subsequent commands on the exact same QueryClient must succeed promptly without hanging.
    const [ver, me] = await Promise.all([
      getVersion(client, { timeoutMs: 2_000 }),
      whoAmI(client, { timeoutMs: 2_000 }),
    ]);
    expect(ver.version).toBe("3.13.8");
    expect(me.nickname).toBe("admin");
  });

  it("enforces the exact 5-second ftstop cliff boundary on Classic FT dial failures", async () => {
    const makeControlClient = (): { readonly client: FileClient; readonly commands: string[] } => {
      const commands: string[] = [];
      const client: FileClient = {
        remoteHost: "127.0.0.1",
        async send(req: CommandRequest): Promise<Array<Record<string, string>>> {
          commands.push(req.command);
          if (req.command === "ftinitupload") {
            return [
              {
                clientftfid: "1",
                serverftfid: "42",
                ftkey: "cliffkey00000001",
                port: "30033",
                seekpos: "0",
              },
            ];
          }
          return [];
        },
      };
      return { client, commands };
    };

    const runWithElapsed = async (elapsedMs: number): Promise<string[]> => {
      let fakeNow = 10_000;
      vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

      const { client, commands } = makeControlClient();
      const slowFailingDialer: FileTransferDialer = async () => {
        fakeNow += elapsedMs;
        throw new FileTransferError(`dial timed out after ${elapsedMs}ms`);
      };

      await expect(
        uploadFile(client, CID, "/cliff.bin", new Uint8Array([1, 2, 3]), {
          overwrite: true,
          dialer: slowFailingDialer,
        }),
      ).rejects.toBeInstanceOf(FileTransferError);
      vi.restoreAllMocks();
      return commands;
    };

    // Under 5,000 ms (4,999 ms): server still holds the negotiated transfer -> MUST send ftstop.
    expect(await runWithElapsed(4_999)).toEqual(["ftinitupload", "ftstop"]);

    // At exactly 5,000 ms and beyond (5,001 ms, 8,000 ms): NEVER send stale ftstop (would crash TS6).
    expect(await runWithElapsed(5_000)).toEqual(["ftinitupload"]);
    expect(await runWithElapsed(5_001)).toEqual(["ftinitupload"]);
    expect(await runWithElapsed(8_000)).toEqual(["ftinitupload"]);
  });

  it("completes an interrupted Classic FT upload and download with resume/seekPosition byte-for-byte identically", async () => {
    const payload = new Uint8Array(randomBytes(192 * 1024));
    const cutAt = 64 * 1024 + 317; // intentionally unaligned offset
    const stored = new Map<string, Buffer>();

    interface PendingTransfer {
      readonly mode: "upload" | "download";
      readonly path: string;
      readonly seekPos: number;
      readonly totalSize: number;
      readonly interruptAt?: number;
    }
    const pending = new Map<string, PendingTransfer>();

    const ftServer: NetServer = createNetServer((socket) => {
      // Absorb ECONNRESET when either side resets an intentionally interrupted transfer.
      socket.on("error", () => {});
      let key: string | undefined;
      let headerBuf = Buffer.alloc(0);
      let transfer: PendingTransfer | undefined;
      let receivedForUpload = 0;

      socket.on("data", (chunk: Buffer) => {
        if (key === undefined) {
          headerBuf = Buffer.concat([headerBuf, chunk]);
          if (headerBuf.length < 16) return;
          key = headerBuf.subarray(0, 16).toString("utf8");
          transfer = pending.get(key);
          if (transfer === undefined) {
            socket.destroy();
            return;
          }
          if (transfer.mode === "download") {
            const full = stored.get(transfer.path) ?? Buffer.alloc(0);
            const slice = full.subarray(transfer.seekPos);
            if (transfer.interruptAt !== undefined) {
              socket.write(slice.subarray(0, transfer.interruptAt), () => socket.destroy());
            } else {
              socket.end(slice);
            }
            return;
          }
          const initialPayload = headerBuf.subarray(16);
          if (initialPayload.length > 0) handleUploadChunk(initialPayload);
          return;
        }
        if (transfer?.mode === "upload") handleUploadChunk(chunk);
      });

      const handleUploadChunk = (data: Buffer): void => {
        const t = transfer!;
        const existing = stored.get(t.path) ?? Buffer.alloc(0);
        const remainingNeeded = t.totalSize - t.seekPos - receivedForUpload;
        const accept = data.subarray(0, Math.max(0, remainingNeeded));

        if (t.interruptAt !== undefined && receivedForUpload + accept.length >= t.interruptAt) {
          const keep = accept.subarray(0, Math.max(0, t.interruptAt - receivedForUpload));
          stored.set(t.path, Buffer.concat([existing, keep]));
          receivedForUpload += keep.length;
          socket.destroy();
          return;
        }

        stored.set(t.path, Buffer.concat([existing, accept]));
        receivedForUpload += accept.length;
        if (t.seekPos + receivedForUpload >= t.totalSize) {
          socket.end();
        }
      };
    });

    ftServer.listen(0, "127.0.0.1");
    await once(ftServer, "listening");
    cleanups.push(async () => {
      const closed = once(ftServer, "close");
      ftServer.close();
      await closed;
    });
    const ftPort = (ftServer.address() as AddressInfo).port;

    let seq = 1;
    let firstUpload = true;
    let firstDownload = true;

    const control: FileClient = {
      remoteHost: "127.0.0.1",
      async send(req: CommandRequest): Promise<Array<Record<string, string>>> {
        const p = Object.fromEntries((req.params ?? []).map(([k, v]) => [k, String(v)]));
        if (req.command === "ftinitupload") {
          const path = p["name"]!;
          const totalSize = Number(p["size"]!);
          const resume = p["resume"] === "1";
          const seekPos = resume ? (stored.get(path)?.length ?? 0) : 0;
          if (!resume) stored.set(path, Buffer.alloc(0));
          const ftkey = `resumekey${String(seq++).padStart(7, "0")}`;
          const interruptAt = firstUpload ? cutAt : undefined;
          firstUpload = false;
          pending.set(ftkey, {
            mode: "upload",
            path,
            seekPos,
            totalSize,
            ...(interruptAt === undefined ? {} : { interruptAt }),
          });
          return [
            {
              clientftfid: p["clientftfid"] ?? "1",
              serverftfid: String(seq),
              ftkey,
              port: String(ftPort),
              seekpos: String(seekPos),
            },
          ];
        }
        if (req.command === "ftgetfileinfo") {
          const size = stored.get(p["name"]!)?.length ?? 0;
          return [
            {
              cid: p["cid"] ?? "1",
              name: p["name"]!,
              size: String(size),
              datetime: "1700000000",
            },
          ];
        }
        if (req.command === "ftinitdownload") {
          const path = p["name"]!;
          const seekPos = Number(p["seekpos"] ?? "0");
          const full = stored.get(path) ?? Buffer.alloc(0);
          const ftkey = `dlreskey${String(seq++).padStart(8, "0")}`;
          const interruptAt = firstDownload ? cutAt : undefined;
          firstDownload = false;
          pending.set(ftkey, {
            mode: "download",
            path,
            seekPos,
            totalSize: full.length,
            ...(interruptAt === undefined ? {} : { interruptAt }),
          });
          return [
            {
              clientftfid: p["clientftfid"] ?? "1",
              serverftfid: String(seq),
              ftkey,
              port: String(ftPort),
              // TS3/TS6 always announce the total file size; bytes streamed start at seekPos.
              size: String(full.length),
            },
          ];
        }
        return [];
      },
    };

    // 1. Interrupted upload drops TCP mid-stream after `cutAt` bytes -> rejects with FileTransferError.
    await expect(
      uploadFile(control, CID, "/resume.bin", payload, { overwrite: true }),
    ).rejects.toBeInstanceOf(FileTransferError);
    expect(stored.get("/resume.bin")?.length).toBe(cutAt);

    // 2. Resumed upload continues from `seekpos = cutAt` and finishes byte-for-byte identical.
    await uploadFile(control, CID, "/resume.bin", payload, { resume: true });
    const assembledUpload = stored.get("/resume.bin")!;
    expect(assembledUpload.length).toBe(payload.byteLength);
    expect(Buffer.compare(assembledUpload, payload)).toBe(0);

    // 3. Interrupted download into a sink stops mid-stream; second call resumes from seekPosition.
    const receivedChunks: Uint8Array[] = [];
    const sink = new WritableStream<Uint8Array>({
      write(chunk) {
        receivedChunks.push(new Uint8Array(chunk));
      },
    });
    await expect(downloadFile(control, CID, "/resume.bin", { dest: sink })).rejects.toBeInstanceOf(
      FileTransferError,
    );
    const partialLen = receivedChunks.reduce((acc, c) => acc + c.byteLength, 0);
    expect(partialLen).toBe(cutAt);

    await downloadFile(control, CID, "/resume.bin", {
      dest: sink,
      seekPosition: BigInt(partialLen),
    });
    const assembledDownload = Buffer.concat(receivedChunks);
    expect(assembledDownload.length).toBe(payload.byteLength);
    expect(Buffer.compare(assembledDownload, payload)).toBe(0);
  });
});
