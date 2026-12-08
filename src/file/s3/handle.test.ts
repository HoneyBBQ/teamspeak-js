import { describe, expect, expectTypeOf, it } from "vitest";
import {
  ServerFamily,
  asChannelID,
  asIconID,
  asUID,
  avatarFileName,
  iconIDOf,
} from "@honeybbq/teamspeak";
import type { ByteSink, CommandRequest } from "@honeybbq/teamspeak";
import { S3CommandName, S3Files, S3TransferError } from "./index.js";
import type { S3AvatarClient, S3CapableClient } from "./index.js";

const CID = asChannelID(7);
const UID_VALUE = asUID("PRXMsRKr0VFxsQFFqTrrMvXuA4xBp2+cyd0c5IR64A0=");
const HTTPS_URL = "https://storage.example/bucket/obj?X-Amz-Signature=sig";
const HTTP_URL = "http://127.0.0.1:9000/bucket/obj?X-Amz-Signature=sig";
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function mockClient(presignedUrl = HTTPS_URL) {
  const sent: CommandRequest[] = [];
  const client: S3AvatarClient = {
    uid: UID_VALUE,
    serverCapabilities: {
      family: ServerFamily.TS6,
      version: "6.0.0-beta14",
      extensions: ["s3"],
    },
    send: async (request: CommandRequest) => {
      sent.push(request);
      if (request.command === S3CommandName.GetPresignedURL) {
        const key = request.rows?.[1]?.find(([k]) => k === "key")?.[1];
        return [{ notify_presigned_urls: "", url: presignedUrl, key: String(key) }];
      }
      if (request.command === S3CommandName.ListFiles) {
        const json = JSON.stringify({ contents: [{ key: "a.txt", size: 2 }] });
        return [{ notify_s3ft_file_list: "", b64_json: Buffer.from(json).toString("base64") }];
      }
      if (request.command.startsWith("s3ft_")) return [{ success: "1" }];
      return [];
    },
  };
  return { client, sent };
}

function mockFetch(...responses: Response[]) {
  const calls: Array<{ url: string; method: string }> = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, method: init?.method ?? "GET" });
    return responses.shift() ?? new Response(null, { status: 200 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("S3Files bound handle", () => {
  it("validates defaults.maxSize on construction", () => {
    const { client } = mockClient();
    expect(() => new S3Files(client, { maxSize: -1 })).toThrow(RangeError);
    expect(() => new S3Files(client, { maxSize: Number.NaN })).toThrow(RangeError);
    expect(() => new S3Files(client, { maxSize: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });

  it("snapshots defaults on construction so post-construction mutation has no effect", async () => {
    const { client } = mockClient(HTTP_URL);
    const defaultFetcher = mockFetch();
    const mutableDefaults = {
      fetch: defaultFetcher.fetch,
      allowInsecureHttp: false,
      maxSize: 4,
    };
    const s3 = new S3Files(client, mutableDefaults);

    // Mutating the caller's object must not loosen egress policy or swap fetch.
    mutableDefaults.allowInsecureHttp = true;
    mutableDefaults.maxSize = 1000;

    await expect(s3.upload(CID, "/a.txt", enc("hi"))).rejects.toBeInstanceOf(S3TransferError);
    expect(defaultFetcher.calls).toEqual([]);
  });

  it("applies bound fetch, allowInsecureHttp, and maxSize across upload, download, avatars, and icons", async () => {
    const { client } = mockClient(HTTP_URL);
    const defaultFetcher = mockFetch(
      new Response(null, { status: 200 }), // upload
      new Response("ok"), // download in-memory
      new Response("streamed"), // download to dest
      new Response(null, { status: 200 }), // uploadAvatar
      new Response("av"), // downloadAvatar
      new Response(null, { status: 200 }), // uploadIcon
      new Response("ic"), // downloadIcon
      new Response("too-large", { headers: { "content-length": "9" } }), // download > maxSize
      new Response("too-large", { headers: { "content-length": "9" } }), // downloadAvatar > maxSize
    );

    const s3 = new S3Files(client, {
      fetch: defaultFetcher.fetch,
      allowInsecureHttp: true,
      maxSize: 5,
    });

    await s3.upload(CID, "/a.txt", enc("hi"));
    expect(dec(await s3.download(CID, "/a.txt"))).toBe("ok");

    const sinkChunks: Uint8Array[] = [];
    const dest: ByteSink = new WritableStream<Uint8Array>({
      write(chunk) {
        sinkChunks.push(new Uint8Array(chunk));
      },
    });
    expect(await s3.download(CID, "/a.txt", { dest })).toBeUndefined();
    expect(sinkChunks.map(dec).join("")).toBe("streamed");

    const md5 = await s3.uploadAvatar(enc("avatar"));
    expect(md5).toHaveLength(32);
    expect(dec((await s3.downloadAvatar(UID_VALUE))!)).toBe("av");

    const iconBytes = new Uint8Array([1, 2, 3, 4]);
    const iconId = await s3.uploadIcon(iconBytes);
    expect(iconId).toBe(iconIDOf(iconBytes));
    expect(dec((await s3.downloadIcon(iconId))!)).toBe("ic");

    await expect(s3.download(CID, "/big.bin")).rejects.toBeInstanceOf(S3TransferError);
    await expect(s3.downloadAvatar(UID_VALUE)).rejects.toBeInstanceOf(S3TransferError);

    expect(defaultFetcher.calls).toHaveLength(9);
  });

  it("lets per-call options override bound defaults (including allowInsecureHttp: false)", async () => {
    const { client } = mockClient(HTTP_URL);
    const defaultFetcher = mockFetch();
    const overrideFetcher = mockFetch(new Response("override-bytes"));

    const s3 = new S3Files(client, {
      fetch: defaultFetcher.fetch,
      allowInsecureHttp: true,
      maxSize: 4,
    });

    // Explicit allowInsecureHttp: false overrides default true.
    await expect(
      s3.upload(CID, "/a.txt", enc("hi"), { allowInsecureHttp: false }),
    ).rejects.toBeInstanceOf(S3TransferError);
    expect(defaultFetcher.calls).toEqual([]);

    // Explicit fetch and maxSize override bound defaults.
    const bytes = await s3.download(CID, "/a.txt", {
      fetch: overrideFetcher.fetch,
      maxSize: 64,
    });
    expect(dec(bytes)).toBe("override-bytes");
    expect(defaultFetcher.calls).toEqual([]);
    expect(overrideFetcher.calls).toHaveLength(1);
  });

  it("delegates list, delete, rename, renameMany, removeAvatar, and removeIcon", async () => {
    const { client, sent } = mockClient();
    const s3 = new S3Files(client);

    expect(await s3.list(CID)).toEqual([{ path: "/a.txt", size: 2n, modifiedAt: undefined }]);
    await s3.delete(CID, "/a.txt");
    await s3.rename(CID, "/a.txt", "/b.txt");
    await s3.renameMany(CID, [{ oldPath: "/b.txt", newPath: "/c.txt" }]);
    await s3.removeAvatar();
    await s3.removeIcon(asIconID(42));

    expect(sent.map((r) => r.command)).toEqual([
      S3CommandName.ListFiles,
      S3CommandName.DeleteFile,
      S3CommandName.RenameFile,
      S3CommandName.RenameFiles,
      S3CommandName.DeleteFile,
      "clientupdate",
      S3CommandName.DeleteFile,
    ]);
    expect(sent[4]?.params).toContainEqual(["key", `/${avatarFileName(UID_VALUE)}`]);
    expect(sent[6]?.params).toContainEqual(["key", "/icons/icon_42"]);
  });

  it("restricts uploadAvatar and removeAvatar at the type level to S3AvatarClient", () => {
    const { client } = mockClient();
    const capableOnly: S3CapableClient = {
      serverCapabilities: client.serverCapabilities,
      send: (request, options) => client.send(request, options),
    };
    const avatarHandle = new S3Files(client);
    const capableHandle = new S3Files(capableOnly);

    expectTypeOf(avatarHandle).toEqualTypeOf<S3Files<S3AvatarClient>>();
    expectTypeOf(capableHandle).toEqualTypeOf<S3Files>();
    expectTypeOf<S3Files<S3AvatarClient>["uploadAvatar"]>().toBeCallableWith(new Uint8Array(1));
    expectTypeOf<S3Files<S3AvatarClient>["removeAvatar"]>().toBeCallableWith();
    expectTypeOf<S3Files["downloadAvatar"]>().toBeCallableWith(UID_VALUE);
    expectTypeOf<S3Files["uploadIcon"]>().toBeCallableWith(new Uint8Array(1));
    expectTypeOf<S3Files["uploadAvatar"]>().thisParameter.toEqualTypeOf<S3Files<S3AvatarClient>>();
    expectTypeOf<S3Files["removeAvatar"]>().thisParameter.toEqualTypeOf<S3Files<S3AvatarClient>>();
  });
});
