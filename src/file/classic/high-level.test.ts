import { createHash } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { Readable, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ErrorCode,
  ServerError,
  asChannelID,
  asIconID,
  asUID,
  fromNodeWritable,
  iconIDOf,
} from "@honeybbq/teamspeak";
import type { ByteSink, ByteSource, CommandOptions, CommandRequest } from "@honeybbq/teamspeak";
import {
  FileTransfer,
  FileTransferError,
  asServerFileTransferID,
  classicAvatarPath,
  classicIconPath,
  downloadAvatar,
  downloadFile,
  downloadIcon,
  uploadAvatar,
  uploadFile,
  uploadIcon,
} from "./index.js";
import type {
  AvatarOwnerClient,
  FileClient,
  FileTransferDialer,
  FileTransferStream,
} from "./index.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.restoreAllMocks();
});

async function transferPort(handle: (socket: Socket) => void): Promise<number> {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    handle(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

const KEY = "KEY-0123456789abcdef";
const UID_ = asUID("KqXRNkJgnzjGFbp0GTCPJN1ODJY=");
const cid = asChannelID(3n);

async function sinkPort(...sizes: number[]) {
  const received: Uint8Array[] = [];
  const pending = [...sizes];
  let remaining = sizes.length;
  let finish: () => void = () => {};
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const port = await transferPort((socket) => {
    let got = 0;
    const want = KEY.length + (pending.shift() ?? 0);
    socket.on("data", (chunk) => {
      received.push(new Uint8Array(Buffer.from(chunk)));
      got += chunk.length;
      if (got >= want) {
        socket.end();
        if (--remaining === 0) finish();
      }
    });
  });
  return { received, port, ended };
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const len = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function makeClient(
  replies: Array<Array<Record<string, string>> | Error>,
  extra: { remoteHost?: string | undefined } = {},
) {
  const sent: CommandRequest[] = [];
  const sentOptions: Array<CommandOptions | undefined> = [];
  const client: FileClient = {
    remoteHost: extra.remoteHost,
    send: async (request, options) => {
      sent.push(request);
      sentOptions.push(options);
      options?.onSent?.();
      const reply = replies.shift() ?? [];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { client, sent, sentOptions };
}

function makeAvatarOwner(
  replies: Array<Array<Record<string, string>> | Error>,
  extra: { remoteHost?: string | undefined } = {},
) {
  const base = makeClient(replies, extra);
  const client: AvatarOwnerClient = {
    ...base.client,
    uid: UID_,
  };
  return { ...base, client };
}

const negotiated = (port: number, extra: Record<string, string> = {}) => [
  {
    clientftfid: "1",
    serverftfid: "9",
    ftkey: KEY,
    port: String(port),
    ...extra,
  },
];

const held = (size: number) => [{ name: "f", size: String(size), datetime: "0", type: "1" }];

/** Custom in-memory dialer recording dial args and uploaded chunks or emitting download chunks. */
function makeMockDialer(
  options: {
    closeAfterDataBytes?: number;
    downloadChunks?: Uint8Array[];
    failDial?: Error;
    failWrite?: Error;
  } = {},
) {
  const dialed: Array<{ host: string; port: number }> = [];
  const writtenChunks: Uint8Array[] = [];
  const dialer: FileTransferDialer = async (host, port) => {
    dialed.push({ host, port });
    if (options.failDial) throw options.failDial;
    let totalWritten = 0;
    let readCtrl: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        readCtrl = controller;
      },
    });
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        if (options.failWrite) throw options.failWrite;
        const copy = new Uint8Array(chunk);
        writtenChunks.push(copy);
        totalWritten += copy.byteLength;
        if (options.downloadChunks !== undefined) {
          for (const piece of options.downloadChunks) readCtrl?.enqueue(piece);
          readCtrl?.close();
        } else if (
          options.closeAfterDataBytes !== undefined &&
          totalWritten >= KEY.length + options.closeAfterDataBytes
        ) {
          readCtrl?.close();
        }
      },
    });
    const stream: FileTransferStream = {
      readable,
      writable,
      close() {
        try {
          readCtrl?.close();
        } catch {
          // already closed
        }
      },
    };
    return stream;
  };
  return { dialer, dialed, writtenChunks };
}

describe("uploadFile", () => {
  it("uses client.remoteHost by default, allows options.host override, and refuses missing host before negotiating", async () => {
    const mock = makeMockDialer({ closeAfterDataBytes: 3 });
    const withHost = makeClient([negotiated(30033), held(3)], { remoteHost: "voice.example" });
    await uploadFile(withHost.client, cid, "dir/a.bin", enc.encode("abc"), {
      dialer: mock.dialer,
      overwrite: true,
    });
    expect(mock.dialed).toEqual([{ host: "voice.example", port: 30033 }]);
    expect(withHost.sent.map((r) => r.command)).toEqual(["ftinitupload", "ftgetfileinfo"]);
    expect(Object.fromEntries(withHost.sent[0]!.params ?? [])).toMatchObject({
      name: "/dir/a.bin",
      cid: 3n,
      size: 3n,
      overwrite: true,
      resume: false,
    });
    expect(Object.fromEntries(withHost.sent[1]!.params ?? [])).toMatchObject({
      cid: 3n,
      name: "/dir/a.bin",
    });

    const overrideMock = makeMockDialer({ closeAfterDataBytes: 1 });
    const overridden = makeClient([negotiated(30033), held(1)], { remoteHost: "::1" });
    await uploadFile(overridden.client, cid, "/x", enc.encode("a"), {
      host: "override.example",
      dialer: overrideMock.dialer,
    });
    expect(overrideMock.dialed).toEqual([{ host: "override.example", port: 30033 }]);

    const noHost = makeClient([]);
    await expect(uploadFile(noHost.client, cid, "/a", enc.encode("abc"))).rejects.toThrow(
      TypeError,
    );
    expect(noHost.sent).toEqual([]);
  });

  it("uploads all four ByteSource types and skips seekPosition on resume for each", async () => {
    const { received, port, ended } = await sinkPort(5, 5, 5, 5, 2, 2, 2, 2);
    const { client } = makeClient(
      [
        negotiated(port),
        held(5),
        negotiated(port),
        held(5),
        negotiated(port),
        held(5),
        negotiated(port),
        held(5),
        negotiated(port, { seekpos: "3" }),
        held(5),
        negotiated(port, { seekpos: "3" }),
        held(5),
        negotiated(port, { seekpos: "3" }),
        held(5),
        negotiated(port, { seekpos: "3" }),
        held(5),
      ],
      { remoteHost: "127.0.0.1" },
    );

    const makeWebStream = (): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode("he"));
          controller.enqueue(enc.encode("llo"));
          controller.close();
        },
      });
    const makeAsyncIter = (): AsyncIterable<Uint8Array> =>
      Readable.from([Buffer.from("he"), Buffer.from("llo")]) as AsyncIterable<Uint8Array>;

    // Fresh uploads
    await uploadFile(client, cid, "/u8", enc.encode("hello"));
    await uploadFile(client, cid, "/blob", new Blob(["hello"]));
    await uploadFile(client, cid, "/rs", makeWebStream(), { size: 5 });
    await uploadFile(client, cid, "/ai", makeAsyncIter(), { size: 5n });

    // Resumed uploads (seekpos=3 -> sends only "lo")
    await uploadFile(client, cid, "/u8", enc.encode("hello"), { resume: true });
    await uploadFile(client, cid, "/blob", new Blob(["hello"]), { resume: true });
    await uploadFile(client, cid, "/rs", makeWebStream(), { resume: true, size: 5 });
    await uploadFile(client, cid, "/ai", makeAsyncIter(), { resume: true, size: 5 });

    await ended;
    expect(dec.decode(concatBytes(received))).toBe(
      `${KEY}hello${KEY}hello${KEY}hello${KEY}hello${KEY}lo${KEY}lo${KEY}lo${KEY}lo`,
    );
  });

  it("reports incremental progress for large Uint8Array uploads", async () => {
    const size = 700 * 1024 + 123;
    const data = new Uint8Array(size).fill(7);
    const { received, port, ended } = await sinkPort(size);
    const { client } = makeClient([negotiated(port), held(size)], { remoteHost: "127.0.0.1" });
    const progress: Array<{ bytes: number; total: number }> = [];

    await uploadFile(client, cid, "/big.bin", data, {
      trace: { progress: (p) => progress.push({ bytes: p.bytes, total: p.total }) },
    });

    await ended;
    expect(concatBytes(received).byteLength).toBe(KEY.length + size);
    expect(progress.length).toBeGreaterThanOrEqual(10);
    expect(progress[0]!.bytes).toBeLessThan(size);
    expect(progress.at(-1)).toEqual({ bytes: size, total: size });
  });

  it("refuses invalid size/stream combinations before negotiating anything", async () => {
    const { client, sent } = makeClient([], { remoteHost: "127.0.0.1" });
    const emptyStream: ByteSource = new ReadableStream<Uint8Array>({
      start(c) {
        c.close();
      },
    });

    await expect(uploadFile(client, cid, "/a", emptyStream)).rejects.toThrow(TypeError);
    await expect(uploadFile(client, cid, "/a", enc.encode("abc"), { size: 4 })).rejects.toThrow(
      TypeError,
    );
    await expect(uploadFile(client, cid, "/a", new Blob(["abc"]), { size: 4 })).rejects.toThrow(
      TypeError,
    );
    await expect(uploadFile(client, cid, "/a", enc.encode("abc"), { size: -1 })).rejects.toThrow(
      RangeError,
    );
    await expect(uploadFile(client, cid, "/a", enc.encode("abc"), { size: -1n })).rejects.toThrow(
      RangeError,
    );
    await expect(uploadFile(client, cid, "/a", enc.encode("abc"), { size: 1.5 })).rejects.toThrow(
      RangeError,
    );
    await expect(
      uploadFile(client, cid, "/a", enc.encode("abc"), { idleTimeoutMs: -5 }),
    ).rejects.toThrow(RangeError);
    expect(sent).toEqual([]);
  });

  it("verifies stored file: rejects mismatch or 2051/2052, tolerates 2568, rethrows other errors", async () => {
    const { port } = await sinkPort(5, 5, 5, 5, 5);

    const short = makeClient([negotiated(port), held(2)], { remoteHost: "127.0.0.1" });
    await expect(uploadFile(short.client, cid, "/a", enc.encode("hello"))).rejects.toThrow(
      /holds 2 of the 5 bytes/,
    );

    for (const code of [ErrorCode.FileNotFound, ErrorCode.FileIOError]) {
      const missing = makeClient([negotiated(port), new ServerError(code, "missing")], {
        remoteHost: "127.0.0.1",
      });
      await expect(
        uploadFile(missing.client, cid, "/a", enc.encode("hello")),
      ).rejects.toBeInstanceOf(FileTransferError);
    }

    const noBrowse = makeClient(
      [negotiated(port), new ServerError(ErrorCode.PermissionsClientInsufficient, "denied")],
      { remoteHost: "127.0.0.1" },
    );
    await expect(
      uploadFile(noBrowse.client, cid, "/a", enc.encode("hello")),
    ).resolves.toBeUndefined();

    const flooded = makeClient(
      [negotiated(port), new ServerError(ErrorCode.ClientIsFlooding, "flooding")],
      { remoteHost: "127.0.0.1" },
    );
    await expect(uploadFile(flooded.client, cid, "/a", enc.encode("hello"))).rejects.toMatchObject({
      code: ErrorCode.ClientIsFlooding,
    });
  });
});

describe("5-second TS6 ftstop crash cliff guard", () => {
  async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  }

  it("stops the negotiated transfer after a pre-connect dial failure < 5s and keeps the dial error", async () => {
    const port = await closedPort();
    for (const run of [
      (c: FileClient) => uploadFile(c, cid, "/a", enc.encode("x")),
      (c: FileClient) => downloadFile(c, cid, "/a"),
      (c: FileClient) =>
        downloadFile(c, cid, "/a", { dest: new WritableStream<Uint8Array>({ write() {} }) }),
      (c: FileClient) => uploadIcon(c, enc.encode("x")),
      (c: FileClient) => downloadIcon(c, asIconID(1)),
      (c: FileClient) => downloadAvatar(c, UID_),
    ]) {
      const { client, sent } = makeClient(
        [negotiated(port, { size: "1" }), new Error("stop fail")],
        {
          remoteHost: "127.0.0.1",
        },
      );
      const error = await run(client).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FileTransferError);
      expect((error as Error).message).toMatch(/connection failed/);
      expect(sent.map((r) => r.command)).toEqual([sent[0]!.command, "ftstop"]);
      expect(Object.fromEntries(sent[1]!.params ?? [])).toMatchObject({ serverftfid: 9 });
    }
  });

  it("never sends ftstop when dial took >= 5s", async () => {
    const { dialer } = makeMockDialer({ failDial: new FileTransferError("timed out") });
    const { client, sent } = makeClient([negotiated(30033)], { remoteHost: "127.0.0.1" });
    const now = vi.spyOn(performance, "now");
    now.mockReturnValueOnce(0).mockReturnValue(5_000);
    await expect(uploadFile(client, cid, "/a", enc.encode("x"), { dialer })).rejects.toBeInstanceOf(
      FileTransferError,
    );
    expect(sent.map((r) => r.command)).toEqual(["ftinitupload"]);
  });

  it("never sends ftstop once the connection opened (key-write or post-connect failure) or on caller abort", async () => {
    // 1. Key-write failure after dialer resolved -> stage: "transfer" -> NO ftstop!
    const keyFail = makeMockDialer({ failWrite: new Error("EPIPE") });
    const keyClient = makeClient([negotiated(30033)], { remoteHost: "127.0.0.1" });
    await expect(
      uploadFile(keyClient.client, cid, "/a", enc.encode("x"), { dialer: keyFail.dialer }),
    ).rejects.toThrow(/failed to send transfer key/);
    expect(keyClient.sent.map((r) => r.command)).toEqual(["ftinitupload"]);

    // 2. Peer accepts connection and drops after receiving key -> NO ftstop!
    const open = await transferPort((socket) => socket.once("data", () => socket.destroy()));
    const dropped = makeClient([negotiated(open, { size: "1" })], { remoteHost: "127.0.0.1" });
    await expect(downloadFile(dropped.client, cid, "/a")).rejects.toBeInstanceOf(FileTransferError);
    expect(dropped.sent.map((r) => r.command)).toEqual(["ftinitdownload"]);

    // 3. Caller AbortSignal -> NO ftstop!
    const dead = await closedPort();
    const aborted = makeClient([negotiated(dead)], { remoteHost: "127.0.0.1" });
    await expect(
      uploadFile(aborted.client, cid, "/a", enc.encode("x"), {
        signal: AbortSignal.abort(new Error("caller")),
      }),
    ).rejects.toThrow("caller");
    expect(aborted.sent.map((r) => r.command)).toEqual(["ftinitupload"]);
  });
});

describe("downloadFile", () => {
  const serve = (body: Uint8Array) =>
    transferPort((socket) => {
      socket.once("data", () => {
        socket.end(body);
      });
    });

  it("downloads into Uint8Array, handles empty files and seekPosition, and supports ByteSink + fromNodeWritable", async () => {
    const p1 = await serve(enc.encode("hello world"));
    const c1 = makeClient([negotiated(p1, { size: "11" })], { remoteHost: "127.0.0.1" });
    const bytes = await downloadFile(c1.client, cid, "dir/a.bin");
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(dec.decode(bytes)).toBe("hello world");

    const pEmpty = await serve(new Uint8Array(0));
    const cEmpty = makeClient([negotiated(pEmpty, { size: "0" })], { remoteHost: "127.0.0.1" });
    expect(await downloadFile(cEmpty.client, cid, "/e")).toHaveLength(0);

    const pSeek = await serve(enc.encode("456789"));
    const cSeek = makeClient([negotiated(pSeek, { size: "10" })], { remoteHost: "127.0.0.1" });
    const partial = await downloadFile(cSeek.client, cid, "/a", { seekPosition: 4n });
    expect(dec.decode(partial)).toBe("456789");

    // Multiple sequential downloads into a single fromNodeWritable sink (maxSize ignored with dest)
    const pMulti = await serve(enc.encode("0123456789"));
    const cMulti = makeClient(
      [negotiated(pMulti, { size: "10" }), negotiated(pMulti, { size: "10" })],
      {
        remoteHost: "127.0.0.1",
      },
    );
    const nodeChunks: Uint8Array[] = [];
    const nodeWritable = new Writable({
      write(chunk: Uint8Array, _enc, cb) {
        nodeChunks.push(new Uint8Array(chunk));
        cb();
      },
    });
    const sink: ByteSink = fromNodeWritable(nodeWritable);
    const r1 = await downloadFile(cMulti.client, cid, "/a", { dest: sink, maxSize: 1 });
    await downloadFile(cMulti.client, cid, "/a", { dest: sink });
    expect(r1).toBeUndefined();
    expect(nodeWritable.writableEnded).toBe(false);
    expect(dec.decode(concatBytes(nodeChunks))).toBe("01234567890123456789");
    await sink.close();
  });

  it("refuses files over maxSize before dialling (calling ftstop) and refuses missing host", async () => {
    const mock = makeMockDialer();
    const { client, sent } = makeClient([negotiated(30033, { size: "11" }), []], {
      remoteHost: "127.0.0.1",
    });
    await expect(
      downloadFile(client, cid, "/a", { dialer: mock.dialer, maxSize: 10 }),
    ).rejects.toBeInstanceOf(FileTransferError);
    expect(mock.dialed).toEqual([]);
    expect(sent.map((r) => r.command)).toEqual(["ftinitdownload", "ftstop"]);

    await expect(downloadFile(client, cid, "/a", { maxSize: -1 })).rejects.toThrow(RangeError);
    const bare = makeClient([]);
    await expect(downloadFile(bare.client, cid, "/a")).rejects.toThrow(TypeError);
    expect(bare.sent).toEqual([]);
  });
});

describe("uploadAvatar, downloadAvatar, uploadIcon, and downloadIcon", () => {
  it("uploadAvatar computes MD5, slices into 64 KiB chunks, verifies stored path, updates client flag, and forwards options", async () => {
    const size = 150 * 1024;
    const data = new Uint8Array(size).fill(7);
    const expectedMd5 = createHash("md5").update(data).digest("hex");
    const mock = makeMockDialer({ closeAfterDataBytes: size });
    const { client, sent, sentOptions } = makeAvatarOwner(
      [negotiated(30033, { seekpos: "0" }), held(size), []],
      { remoteHost: "voice.example" },
    );

    const controller = new AbortController();
    let onSentCalls = 0;
    const progress: number[] = [];
    const hash = await uploadAvatar(client, data, {
      dialer: mock.dialer,
      signal: controller.signal,
      timeoutMs: 3210,
      idleTimeoutMs: 9000,
      onSent: () => {
        onSentCalls++;
      },
      trace: { progress: (p) => progress.push(p.bytes) },
    });

    expect(hash).toBe(expectedMd5);
    expect(mock.dialed).toEqual([{ host: "voice.example", port: 30033 }]);
    // First write is ftkey, then 3 data chunks of 64 KiB / 64 KiB / remainder.
    expect(mock.writtenChunks.slice(1).map((c) => c.byteLength)).toEqual([
      65_536,
      65_536,
      size - 131_072,
    ]);
    expect(progress.at(-1)).toBe(size);
    expect(sent.map((r) => r.command)).toEqual(["ftinitupload", "ftgetfileinfo", "clientupdate"]);
    expect(Object.fromEntries(sent[0]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: `/avatar_${expectedMd5}`,
      overwrite: true,
    });
    expect(Object.fromEntries(sent[1]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: classicAvatarPath(UID_),
    });
    expect(Object.fromEntries(sent[2]!.params ?? [])).toMatchObject({
      client_flag_avatar: expectedMd5,
    });
    expect(onSentCalls).toBe(3);
    for (const opt of sentOptions) {
      expect(opt?.signal).toBe(controller.signal);
      expect(opt?.timeoutMs).toBe(3210);
    }
  });

  it("uploadIcon computes CRC-32 iconID, slices into 64 KiB chunks, and verifies stored path", async () => {
    const size = 130 * 1024;
    const data = new Uint8Array(size).fill(3);
    const mock = makeMockDialer({ closeAfterDataBytes: size });
    const { client, sent } = makeClient([negotiated(30033), held(size)], {
      remoteHost: "voice.example",
    });

    let onSentCalls = 0;
    const id = await uploadIcon(client, data, {
      dialer: mock.dialer,
      timeoutMs: 1200,
      onSent: () => {
        onSentCalls++;
      },
    });

    expect(id).toBe(iconIDOf(data));
    expect(mock.writtenChunks.slice(1).map((c) => c.byteLength)).toEqual([
      65_536,
      65_536,
      size - 131_072,
    ]);
    expect(sent.map((r) => r.command)).toEqual(["ftinitupload", "ftgetfileinfo"]);
    expect(Object.fromEntries(sent[0]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: classicIconPath(id),
    });
    expect(onSentCalls).toBe(2);
  });

  it("downloadAvatar and downloadIcon return bytes, undefined on 2051/2054, and enforce maxSize", async () => {
    const okDial = makeMockDialer({ downloadChunks: [new Uint8Array([1, 2, 3])] });
    const ok = makeClient([negotiated(30033, { size: "3" })], { remoteHost: "voice.example" });
    expect(await downloadAvatar(ok.client, UID_, { dialer: okDial.dialer })).toEqual(
      new Uint8Array([1, 2, 3]),
    );

    const ts6Missing = makeClient([new ServerError(ErrorCode.FileNotFound, "not found")], {
      remoteHost: "voice.example",
    });
    expect(await downloadAvatar(ts6Missing.client, UID_)).toBeUndefined();

    const ts3Missing = makeClient([new ServerError(ErrorCode.FileInvalidPath, "invalid path")], {
      remoteHost: "voice.example",
    });
    expect(await downloadIcon(ts3Missing.client, asIconID(9))).toBeUndefined();
    expect(Object.fromEntries(ts3Missing.sent[0]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: "/icon_9",
    });

    const tooBig = makeClient([negotiated(30033, { size: "11" }), []], {
      remoteHost: "voice.example",
    });
    await expect(downloadAvatar(tooBig.client, UID_, { maxSize: 10 })).rejects.toBeInstanceOf(
      FileTransferError,
    );
    expect(tooBig.sent.map((r) => r.command)).toEqual(["ftinitdownload", "ftstop"]);
    await expect(downloadIcon(tooBig.client, asIconID(1), { maxSize: -1 })).rejects.toThrow(
      RangeError,
    );
  });
});

describe("FileTransfer bound session handle", () => {
  it("applies bound defaults across transfers, allows per-call overrides, and snapshots defaults", async () => {
    const defaultMock = makeMockDialer({ closeAfterDataBytes: 3 });
    const overrideMock = makeMockDialer({ closeAfterDataBytes: 3 });
    const dlMock = makeMockDialer({ downloadChunks: [enc.encode("hi")] });
    const traceEvents: string[] = [];

    const mutableDefaults = {
      dialer: defaultMock.dialer,
      host: "proxy.local",
      idleTimeoutMs: 5000,
      maxSize: 10,
      trace: {
        done: () => {
          traceEvents.push("default-done");
        },
      },
    };

    const { client, sent } = makeAvatarOwner(
      [
        negotiated(30033),
        held(3),
        negotiated(30033),
        held(3),
        negotiated(30033, { size: "2" }),
        negotiated(30033, { size: "11" }),
        [],
        negotiated(30033),
        held(3),
        [],
        negotiated(30033),
        held(3),
        negotiated(30033, { size: "2" }),
        negotiated(30033, { size: "2" }),
      ],
      { remoteHost: "client-host.local" },
    );

    const ft = new FileTransfer(client, mutableDefaults);
    // Mutating defaults after construction must not affect the handle.
    mutableDefaults.host = "mutated.local";
    mutableDefaults.trace.done = () => {
      traceEvents.push("mutated-done");
    };

    // 1. Inherits defaults (dialer, host, trace)
    await ft.upload(cid, "/a.bin", enc.encode("abc"));
    expect(defaultMock.dialed).toEqual([{ host: "proxy.local", port: 30033 }]);
    expect(traceEvents).toEqual(["default-done"]);

    // 2. Per-call overrides beat bound defaults
    await ft.upload(cid, "/b.bin", enc.encode("xyz"), {
      dialer: overrideMock.dialer,
      host: "custom.local",
      trace: {
        done: () => {
          traceEvents.push("override-done");
        },
      },
    });
    expect(overrideMock.dialed).toEqual([{ host: "custom.local", port: 30033 }]);
    expect(traceEvents).toEqual(["default-done", "override-done"]);

    // 3. download (in-memory & maxSize default)
    const got = await ft.download(cid, "/c.bin", { dialer: dlMock.dialer });
    expect(dec.decode(got)).toBe("hi");
    await expect(ft.download(cid, "/huge.bin")).rejects.toBeInstanceOf(FileTransferError);

    // 4. uploadAvatar (available because bound to AvatarOwnerClient), uploadIcon, downloadAvatar, downloadIcon
    const avatarHash = await ft.uploadAvatar(enc.encode("img"));
    expect(avatarHash).toBe(createHash("md5").update("img").digest("hex"));
    const iconId = await ft.uploadIcon(enc.encode("ico"));
    expect(iconId).toBe(iconIDOf(enc.encode("ico")));
    const dlAvatar = await ft.downloadAvatar(UID_, { dialer: dlMock.dialer });
    expect(dlAvatar).toBeDefined();
    expect(dec.decode(dlAvatar)).toBe("hi");
    const dlIcon = await ft.downloadIcon(iconId, { dialer: dlMock.dialer });
    expect(dlIcon).toBeDefined();
    expect(dec.decode(dlIcon)).toBe("hi");

    expect(sent.length).toBeGreaterThan(0);
  });

  it("delegates all control methods and download(dest) overload, and validates defaults eagerly", async () => {
    const dlMock = makeMockDialer({ downloadChunks: [enc.encode("streamed")] });
    const { client, sent } = makeClient(
      [
        [{ name: "f.txt", size: "1", datetime: "1700000000", type: "1" }],
        [{ name: "f.txt", size: "1", datetime: "1700000000", type: "1" }],
        [{ name: "/f.txt", size: "1", datetime: "1700000000" }],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        negotiated(30033, { size: "8" }),
      ],
      { remoteHost: "127.0.0.1" },
    );

    expect(() => new FileTransfer(client, { idleTimeoutMs: -1 })).toThrow(RangeError);
    expect(() => new FileTransfer(client, { maxSize: -1 })).toThrow(RangeError);

    const ft = new FileTransfer(client, { dialer: dlMock.dialer });

    // Type-level check: uploadAvatar is unavailable when bound only to FileClient (no uid).
    const _typeCheck = (): Promise<string> =>
      // @ts-expect-error FileClient does not satisfy AvatarOwnerClient
      ft.uploadAvatar(new Uint8Array(0));
    expect(typeof _typeCheck).toBe("function");

    expect(await ft.list(cid, "/")).toHaveLength(1);
    expect(await ft.listRecursive(cid, "/")).toHaveLength(1);
    expect((await ft.getInfo(cid, "/f.txt")).size).toBe(1n);
    await ft.createDirectory(cid, "/dir");
    await ft.delete(cid, "/f.txt");
    await ft.rename(cid, "/a", "/b");
    expect(await ft.listActive()).toEqual([]);
    await ft.stop(asServerFileTransferID(7));
    expect(await ft.removeAvatar()).toBe(true);
    await ft.removeIcon(asIconID(42));

    const chunks: Uint8Array[] = [];
    const dest = new WritableStream<Uint8Array>({
      write(chunk) {
        chunks.push(new Uint8Array(chunk));
      },
    });
    const res = await ft.download(cid, "/s", { dest });
    expect(res).toBeUndefined();
    expect(dec.decode(concatBytes(chunks))).toBe("streamed");

    expect(sent.map((r) => r.command)).toEqual([
      "ftgetfilelist",
      "ftgetfilelist",
      "ftgetfileinfo",
      "ftcreatedir",
      "ftdeletefile",
      "ftrenamefile",
      "ftlist",
      "ftstop",
      "ftdeletefile",
      "ftdeletefile",
      "ftinitdownload",
    ]);
  });
});
