import { createServer, connect, type Server, type Socket } from "node:net";
import { Duplex, PassThrough, Readable, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fromNodeWritable } from "@honeybbq/teamspeak";
import type { ByteSink, ByteSource } from "@honeybbq/teamspeak";
import {
  FileTransferError,
  FileTransferStage,
  asClientFileTransferID,
  asServerFileTransferID,
  dialFileTransfer,
  downloadFileData,
  fromNodeSocket,
  uploadFileData,
} from "./index.js";
import type {
  FileDownloadInfo,
  FileTransferDialer,
  FileTransferStream,
  FileTransferTrace,
  FileUploadInfo,
} from "./index.js";

function deferred<T = void>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const enc = new TextEncoder();
const dec = new TextDecoder();

const servers: Server[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const server of servers.splice(0)) server.close();
  vi.restoreAllMocks();
});

async function listen(handle: (socket: Socket) => void): Promise<Server> {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    handle(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

const portOf = (server: Server): number => (server.address() as { port: number }).port;

/** Pure Web Streams in-memory transport recording written bytes and closing readable after `closeAfterBytes`. */
function memoryStream(
  options: {
    failWrite?: Error;
    closeAfterBytes?: number;
    responseChunks?: Uint8Array[];
    localAddr?: string;
  } = {},
): { stream: FileTransferStream; written: Uint8Array[]; closed: () => boolean } {
  const written: Uint8Array[] = [];
  let totalWritten = 0;
  let isClosed = false;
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
      written.push(copy);
      totalWritten += copy.byteLength;
      if (options.responseChunks !== undefined && totalWritten > 0) {
        const toSend = options.responseChunks.splice(0);
        for (const piece of toSend) readCtrl?.enqueue(piece);
        readCtrl?.close();
      } else if (options.closeAfterBytes !== undefined && totalWritten >= options.closeAfterBytes) {
        readCtrl?.close();
      }
    },
  });

  const stream: FileTransferStream = {
    readable,
    writable,
    localAddr: options.localAddr,
    close() {
      isClosed = true;
      try {
        readCtrl?.close();
      } catch {
        // already closed
      }
    },
  };
  return { stream, written, closed: () => isClosed };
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

function memorySink(fail?: Error): { sink: ByteSink; chunks: Uint8Array[]; closed: () => boolean } {
  const chunks: Uint8Array[] = [];
  let closed = false;
  const sink: ByteSink = new WritableStream<Uint8Array>({
    write(chunk) {
      if (fail) throw fail;
      chunks.push(new Uint8Array(chunk));
    },
    close() {
      closed = true;
    },
  });
  return { sink, chunks, closed: () => closed };
}

describe("dialFileTransfer", () => {
  it("uses a supplied custom dialer instead of direct TCP and writes the transfer key", async () => {
    const { stream, written } = memoryStream({ localAddr: "10.0.0.1:40000" });
    const calls: Array<[string, number]> = [];

    const result = await dialFileTransfer("transfer.example", 30033, "the-key", {
      dialer: async (host, port) => {
        calls.push([host, port]);
        return stream;
      },
    });

    expect(calls).toEqual([["transfer.example", 30033]]);
    expect(result).toBe(stream);
    expect(dec.decode(concatBytes(written))).toBe("the-key");
    expect(stream.writable.locked).toBe(false);
    result.close();
  });

  it("surfaces a key write failure as a FileTransferError and closes the stream", async () => {
    const { stream, closed } = memoryStream({ failWrite: new Error("broken pipe") });

    await expect(dialFileTransfer("h", 1, "k", { dialer: async () => stream })).rejects.toThrow(
      /failed to send transfer key/,
    );
    expect(closed()).toBe(true);
  });

  it("wraps a non-FileTransferError dialer failure as FileTransferError", async () => {
    const cause = new Error("proxy down");
    const err = await dialFileTransfer("h", 1, "k", {
      dialer: async () => {
        throw cause;
      },
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(FileTransferError);
    expect((err as Error).cause).toBe(cause);
  });

  it("rejects with the signal's reason when aborted and closes a late-resolving custom dialer", async () => {
    const reason = new Error("stop");
    await expect(
      dialFileTransfer("127.0.0.1", 1, "k", { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);

    const controller = new AbortController();
    const { stream, closed } = memoryStream();
    const late = deferred<FileTransferStream>();
    const pending = dialFileTransfer("127.0.0.1", 30033, "k", {
      signal: controller.signal,
      dialer: () => late.promise,
    });
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    late.resolve(stream);
    await vi.waitFor(() => expect(closed()).toBe(true));
  });

  it("refuses invalid ports before dialling", async () => {
    const dialer = vi.fn<FileTransferDialer>(async () => memoryStream().stream);
    for (const bad of [0, 65536, -1, 1.5, Number.NaN]) {
      await expect(dialFileTransfer("h", bad, "k", { dialer })).rejects.toBeInstanceOf(
        FileTransferError,
      );
    }
    expect(dialer).not.toHaveBeenCalled();
    const ok = await dialFileTransfer("h", 65535, "k", { dialer });
    expect(ok).toBeDefined();
    ok.close();
  });

  it("applies the idle limit and abort signal to a stuck key write and destroys the underlying socket", async () => {
    vi.useFakeTimers();
    const idleWriteStarted = deferred();
    const stuckIdle = new Duplex({
      read() {},
      write() {
        idleWriteStarted.resolve();
      },
    });
    const idlePending = dialFileTransfer("h", 1, "k", {
      dialer: async () => fromNodeSocket(stuckIdle),
      idleTimeoutMs: 30,
    }).catch((e: unknown) => e);
    await idleWriteStarted.promise;
    await vi.advanceTimersByTimeAsync(30);
    const idleErr = await idlePending;
    expect(idleErr).toBeInstanceOf(FileTransferError);
    expect(((idleErr as Error).cause as Error).name).toBe("TimeoutError");
    expect(stuckIdle.destroyed).toBe(true);

    const abortWriteStarted = deferred();
    const stuckAbort = new Duplex({
      read() {},
      write() {
        abortWriteStarted.resolve();
      },
    });
    const controller = new AbortController();
    const reason = new Error("enough");
    const pending = dialFileTransfer("h", 1, "k", {
      dialer: async () => fromNodeSocket(stuckAbort),
      signal: controller.signal,
      idleTimeoutMs: 0,
    });
    await abortWriteStarted.promise;
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(stuckAbort.destroyed).toBe(true);
  });

  it("rejects invalid idleTimeoutMs with RangeError", async () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(dialFileTransfer("h", 1, "k", { idleTimeoutMs: bad })).rejects.toThrow(
        RangeError,
      );
    }
  });
});

describe("uploadFileData", () => {
  const baseInfo = {
    port: 0,
    fileTransferKey: "key",
    clientFileTransferID: asClientFileTransferID(1),
    serverFileTransferID: asServerFileTransferID(1),
  };

  async function closingAfter(bytes: number): Promise<{ server: Server; got: Uint8Array[] }> {
    const got: Uint8Array[] = [];
    const server = await listen((socket) => {
      let received = 0;
      socket.on("data", (chunk) => {
        got.push(new Uint8Array(Buffer.from(chunk)));
        received += chunk.length;
        if (received >= bytes) socket.end();
      });
    });
    return { server, got };
  }

  it("uploads all four ByteSource variants: Uint8Array, Blob, ReadableStream, and AsyncIterable", async () => {
    const payload = "hello";
    const sources: ByteSource[] = [
      enc.encode(payload),
      new Blob([payload]),
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode("he"));
          controller.enqueue(enc.encode("llo"));
          controller.close();
        },
      }),
      Readable.from([Buffer.from("hel"), Buffer.from("lo")]) as AsyncIterable<Uint8Array>,
    ];

    for (const source of sources) {
      const { server, got } = await closingAfter("keyhello".length);
      const info: FileUploadInfo = {
        ...baseInfo,
        port: portOf(server),
        size: 5n,
        seekPosition: 0n,
      };
      await uploadFileData("127.0.0.1", info, source);
      expect(dec.decode(concatBytes(got))).toBe("keyhello");
    }
  });

  it("resolves only once the server has closed the connection (TeamSpeak half-close quirk)", async () => {
    const allReceived = deferred();
    const releaseClose = deferred();
    let received = 0;
    let serverSawFin = false;
    const server = await listen((socket) => {
      socket.on("end", () => {
        serverSawFin = true;
      });
      socket.on("data", (chunk) => {
        received += chunk.length;
        if (received >= "keyhello".length) {
          allReceived.resolve();
          void releaseClose.promise.then(() => socket.end());
        }
      });
    });
    const info: FileUploadInfo = {
      ...baseInfo,
      port: portOf(server),
      size: 5n,
      seekPosition: 0n,
    };

    let resolved = false;
    const upload = uploadFileData("127.0.0.1", info, enc.encode("hello")).then(() => {
      resolved = true;
    });

    await allReceived.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(resolved).toBe(false);
    expect(serverSawFin).toBe(false);

    releaseClose.resolve();
    await upload;
    expect(resolved).toBe(true);
  });

  it("fails an upload the server never closes, at the idle limit", async () => {
    const { server } = await closingAfter(Number.POSITIVE_INFINITY);
    const info: FileUploadInfo = {
      ...baseInfo,
      port: portOf(server),
      size: 5n,
      seekPosition: 0n,
    };

    const error = await uploadFileData("127.0.0.1", info, enc.encode("hello"), {
      idleTimeoutMs: 100,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FileTransferError);
    expect(((error as Error).cause as Error).name).toBe("TimeoutError");
  });

  it("fails an upload the server closes before every byte is written", async () => {
    const serverClosed = deferred();
    const server = await listen((socket) => {
      socket.on("data", () => {
        socket.destroy();
        serverClosed.resolve();
      });
    });
    const info: FileUploadInfo = {
      ...baseInfo,
      port: portOf(server),
      size: 5_000_000n,
      seekPosition: 0n,
    };
    const chunk = new Uint8Array(64 * 1024);
    const source: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield chunk;
        await serverClosed.promise;
        for (;;) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          yield chunk;
        }
      },
    };

    await expect(
      uploadFileData("127.0.0.1", info, source, { idleTimeoutMs: 2_000 }),
    ).rejects.toBeInstanceOf(FileTransferError);
  });

  it("destroys the underlying Node socket once the upload is done", async () => {
    const { server } = await closingAfter("keyhello".length);
    let socket: Socket | undefined;
    const info: FileUploadInfo = {
      ...baseInfo,
      port: portOf(server),
      size: 5n,
      seekPosition: 0n,
    };

    await uploadFileData("127.0.0.1", info, enc.encode("hello"), {
      dialer: (host, port) =>
        new Promise<FileTransferStream>((resolve, reject) => {
          const s = connect({ host, port });
          socket = s;
          s.once("connect", () => resolve(fromNodeSocket(s)));
          s.once("error", reject);
        }),
    });

    expect(socket?.destroyed).toBe(true);
  });

  it("fails sources shorter or longer than declared size and sends zero excess", async () => {
    const shortServer = await closingAfter(Number.POSITIVE_INFINITY);
    const shortErr = await uploadFileData(
      "127.0.0.1",
      { ...baseInfo, port: portOf(shortServer.server), size: 10n, seekPosition: 0n },
      enc.encode("hello"),
    ).catch((e: unknown) => e);
    expect(shortErr).toBeInstanceOf(FileTransferError);
    expect((shortErr as Error).message).toMatch(/ended after 5 of the declared 10 bytes/);

    const longGot: Uint8Array[] = [];
    const longClosed = deferred();
    const longServer = await listen((socket) => {
      socket.on("data", (chunk) => longGot.push(new Uint8Array(Buffer.from(chunk))));
      socket.once("close", () => longClosed.resolve());
    });
    const longErr = await uploadFileData(
      "127.0.0.1",
      { ...baseInfo, port: portOf(longServer), size: 5n, seekPosition: 0n },
      enc.encode("hello-and-more"),
    ).catch((e: unknown) => e);
    await longClosed.promise;
    expect(longErr).toBeInstanceOf(FileTransferError);
    expect((longErr as Error).message).toMatch(/more than the declared 5 bytes/);
    expect(dec.decode(concatBytes(longGot))).toBe("keyhello");
  });

  it("sends only the remaining bytes from seekPosition and rejects invalid seekPosition", async () => {
    const { server, got } = await closingAfter("key789".length);
    await uploadFileData(
      "127.0.0.1",
      { ...baseInfo, port: portOf(server), size: 10n, seekPosition: 7n },
      enc.encode("789"),
    );
    expect(dec.decode(concatBytes(got))).toBe("key789");

    await expect(
      uploadFileData(
        "127.0.0.1",
        { ...baseInfo, port: portOf(server), size: 10n, seekPosition: 11n },
        new Uint8Array(0),
      ),
    ).rejects.toBeInstanceOf(FileTransferError);
  });
});

describe("downloadFileData", () => {
  const baseInfo: FileDownloadInfo = {
    clientFileTransferID: asClientFileTransferID(1),
    serverFileTransferID: asServerFileTransferID(1),
    fileTransferKey: "key",
    port: 0,
    size: 5n,
    seekPosition: 0n,
  };

  async function runDownload(
    send: (socket: Socket) => void,
    size: bigint,
    options: { idleTimeoutMs?: number; seekPosition?: bigint } = {},
  ): Promise<{ error: unknown; written: string }> {
    const server = await listen(send);
    const { sink, chunks } = memorySink();
    let error: unknown;
    try {
      await downloadFileData(
        "127.0.0.1",
        {
          ...baseInfo,
          port: portOf(server),
          size,
          seekPosition: options.seekPosition ?? 0n,
        },
        sink,
        { idleTimeoutMs: options.idleTimeoutMs },
      );
    } catch (e) {
      error = e;
    }
    return { error, written: dec.decode(concatBytes(chunks)) };
  }

  it("completes exact-size downloads, rejects short downloads, and rejects excess without writing it", async () => {
    expect(await runDownload((s) => s.end("hello"), 5n)).toEqual({
      error: undefined,
      written: "hello",
    });

    const short = await runDownload((s) => s.end("hel"), 5n);
    expect(short.error).toBeInstanceOf(FileTransferError);
    expect((short.error as Error).message).toMatch(/ended after 3 of the announced 5 bytes/);
    expect(short.written).toBe("hel");

    const long = await runDownload((s) => s.end("hello-and-more"), 5n);
    expect(long.error).toBeInstanceOf(FileTransferError);
    expect((long.error as Error).message).toMatch(/more than the announced 5 bytes/);
    expect(long.written).toBe("hello");
  });

  it("leaves a Web ByteSink and a fromNodeWritable sink open across multiple sequential downloads", async () => {
    const server = await listen((socket) => socket.end("hello"));
    const port = portOf(server);

    // 1. Plain Web WritableStream
    const mem = memorySink();
    await downloadFileData("127.0.0.1", { ...baseInfo, port }, mem.sink);
    expect(mem.closed()).toBe(false);
    expect(mem.sink.locked).toBe(false);
    await downloadFileData("127.0.0.1", { ...baseInfo, port }, mem.sink);
    expect(dec.decode(concatBytes(mem.chunks))).toBe("hellohello");
    expect(mem.closed()).toBe(false);

    // 2. fromNodeWritable(Node Writable)
    const nodeChunks: Uint8Array[] = [];
    let ended = false;
    const nodeDest = new Writable({
      write(chunk: Uint8Array, _encoding, callback) {
        nodeChunks.push(new Uint8Array(chunk));
        callback();
      },
    });
    nodeDest.on("finish", () => {
      ended = true;
    });
    const adapted = fromNodeWritable(nodeDest);
    await downloadFileData("127.0.0.1", { ...baseInfo, port }, adapted);
    await downloadFileData("127.0.0.1", { ...baseInfo, port }, adapted);
    expect(ended).toBe(false);
    expect(nodeDest.writableEnded).toBe(false);
    expect(nodeDest.destroyed).toBe(false);
    expect(dec.decode(concatBytes(nodeChunks))).toBe("hellohello");
    await adapted.close();
  });

  it("does not close or lock the destination when the transfer fails", async () => {
    const mem = memorySink();
    const server = await listen((socket) => socket.end("hel"));

    await expect(
      downloadFileData("127.0.0.1", { ...baseInfo, port: portOf(server) }, mem.sink),
    ).rejects.toBeInstanceOf(FileTransferError);
    expect(mem.closed()).toBe(false);
    expect(mem.sink.locked).toBe(false);
  });

  it("propagates the destination sink's own error untouched", async () => {
    const boom = new Error("disk full");
    const mem = memorySink(boom);
    const server = await listen((socket) => socket.end("hello"));

    await expect(
      downloadFileData("127.0.0.1", { ...baseInfo, port: portOf(server) }, mem.sink),
    ).rejects.toBe(boom);
  });

  it("expects bytes from seekPosition to end and rejects seekPosition past size", async () => {
    const exact = await runDownload((s) => s.end("456789"), 10n, { seekPosition: 4n });
    expect(exact).toEqual({ error: undefined, written: "456789" });

    const short = await runDownload((s) => s.end("4567"), 10n, { seekPosition: 4n });
    expect((short.error as Error).message).toMatch(/ended after 4 of the announced 6 bytes/);

    const long = await runDownload((s) => s.end("4567890"), 10n, { seekPosition: 4n });
    expect((long.error as Error).message).toMatch(/more than the announced 6 bytes/);

    const bad = await runDownload(() => {}, 10n, { seekPosition: 11n });
    expect(bad.error).toBeInstanceOf(FileTransferError);
  });

  it("aborts in-progress download on AbortSignal and destroys socket on idle timeout", async () => {
    const hanging = await listen((socket) => {
      socket.write("partial");
    });
    const controller = new AbortController();
    const received: Uint8Array[] = [];
    const dest = new WritableStream<Uint8Array>({
      write(chunk) {
        received.push(new Uint8Array(chunk));
        controller.abort(new Error("enough"));
      },
    });
    await expect(
      downloadFileData("127.0.0.1", { ...baseInfo, port: portOf(hanging), size: 100n }, dest, {
        signal: controller.signal,
      }),
    ).rejects.toThrow("enough");
    expect(dec.decode(concatBytes(received))).toBe("partial");

    let serverSide: Socket | undefined;
    const { error } = await runDownload(
      (socket) => {
        serverSide = socket;
        socket.resume();
        socket.write("he");
      },
      5n,
      { idleTimeoutMs: 50 },
    );
    expect(error).toBeInstanceOf(FileTransferError);
    expect(((error as Error).cause as Error).name).toBe("TimeoutError");
    await vi.waitFor(() => expect(serverSide?.destroyed).toBe(true));
  });
});

describe("FileTransferTrace", () => {
  const KEY = "SECRET-KEY-123";
  const infoOf = (size: number | bigint): FileUploadInfo => ({
    port: 30033,
    fileTransferKey: KEY,
    size: BigInt(size),
    seekPosition: 0n,
    clientFileTransferID: asClientFileTransferID(1),
    serverFileTransferID: asServerFileTransferID(1),
  });

  function recording(): {
    trace: FileTransferTrace;
    calls: Array<[string, Record<string, unknown>]>;
  } {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const record =
      (name: string) =>
      (i: object): void => {
        calls.push([name, i as Record<string, unknown>]);
      };
    return {
      trace: {
        dialStart: record("dialStart"),
        dialDone: record("dialDone"),
        progress: record("progress"),
        done: record("done"),
        failed: record("failed"),
      },
      calls,
    };
  }

  it("reports upload order, coalesced progress, and final done", async () => {
    const { trace, calls } = recording();
    const chunk = new Uint8Array(20 * 1024).fill(1);
    const size = chunk.byteLength * 10;
    const source: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        for (let i = 0; i < 10; i++) yield chunk;
      },
    };

    await uploadFileData("files.example", infoOf(size), source, {
      dialer: async () => memoryStream({ closeAfterBytes: KEY.length + size }).stream,
      trace,
    });

    const names = calls.map(([n]) => n);
    expect(names.slice(0, 2)).toEqual(["dialStart", "dialDone"]);
    expect(names.slice(-2)).toEqual(["progress", "done"]);
    expect(names.filter((n) => n === "done" || n === "failed")).toEqual(["done"]);
    expect(calls[0]![1]).toEqual({ addr: "files.example:30033" });
    expect(calls[1]![1]).toMatchObject({ addr: "files.example:30033", localAddr: "" });

    const progress = calls.filter(([n]) => n === "progress").map(([, i]) => i);
    const bytes = progress.map((p) => p["bytes"] as number);
    expect(progress.length).toBeLessThan(10);
    expect(bytes).toEqual([...bytes].sort((a, b) => a - b));
    expect(bytes.at(-1)).toBe(size);
    for (const p of progress) expect(p["total"]).toBe(size);
    expect(calls.at(-1)![1]).toMatchObject({ bytes: size });
    expect(calls.at(-1)![1]["durationMs"]).toBeGreaterThanOrEqual(0);
  });

  it("reports download progress and empty transfer progress", async () => {
    const dl = recording();
    const download: FileDownloadInfo = {
      ...infoOf(10),
      size: 10n,
    };
    await downloadFileData("h", download, memorySink().sink, {
      dialer: async () => memoryStream({ responseChunks: [enc.encode("0123456789")] }).stream,
      trace: dl.trace,
    });
    expect(dl.calls.filter(([n]) => n === "progress").at(-1)![1]).toEqual({ bytes: 10, total: 10 });
    expect(dl.calls.at(-1)![0]).toBe("done");

    const empty = recording();
    await uploadFileData("h", infoOf(0), new Uint8Array(0), {
      dialer: async () => memoryStream({ closeAfterBytes: KEY.length }).stream,
      trace: empty.trace,
    });
    expect(empty.calls.filter(([n]) => n === "progress").at(-1)![1]).toEqual({
      bytes: 0,
      total: 0,
    });
    expect(empty.calls.at(-1)![0]).toBe("done");
  });

  it("reports pre-connect dialer rejection as stage dial and key-write/data failure as stage transfer", async () => {
    const dialFail = recording();
    await expect(
      uploadFileData("h", infoOf(1), enc.encode("x"), {
        dialer: async () => {
          throw new FileTransferError("ECONNREFUSED");
        },
        trace: dialFail.trace,
      }),
    ).rejects.toThrow("ECONNREFUSED");
    expect(dialFail.calls.map(([n]) => n)).toEqual(["dialStart", "failed"]);
    expect(dialFail.calls[1]![1]).toMatchObject({ stage: FileTransferStage.Dial, bytes: 0 });

    const keyFail = recording();
    await expect(
      uploadFileData("h", infoOf(1), enc.encode("x"), {
        dialer: async () => memoryStream({ failWrite: new Error("broken pipe") }).stream,
        trace: keyFail.trace,
      }),
    ).rejects.toThrow(/failed to send transfer key/);
    expect(keyFail.calls.map(([n]) => n)).toEqual(["dialStart", "failed"]);
    expect(keyFail.calls[1]![1]).toMatchObject({ stage: FileTransferStage.Transfer, bytes: 0 });

    const dataFail = recording();
    const controller = new AbortController();
    const reason = new Error("stop");
    const source: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield new Uint8Array(100 * 1024);
        controller.abort(reason);
        yield new Uint8Array(100 * 1024);
      },
    };
    await expect(
      uploadFileData("h", infoOf(1024 * 1024), source, {
        dialer: async () => memoryStream({ closeAfterBytes: KEY.length + 1024 * 1024 }).stream,
        signal: controller.signal,
        trace: dataFail.trace,
      }),
    ).rejects.toBe(reason);
    const names = dataFail.calls.map(([n]) => n);
    expect(names.filter((n) => n === "done" || n === "failed")).toEqual(["failed"]);
    expect(dataFail.calls.at(-1)![1]).toMatchObject({ stage: FileTransferStage.Transfer });
  });

  it("reports standalone dialFileTransfer, never leaks transfer key, isolates hook errors, and snapshots trace", async () => {
    const ok = recording();
    const opened = await dialFileTransfer("h", 1, KEY, {
      dialer: async () => memoryStream().stream,
      trace: ok.trace,
    });
    opened.close();
    expect(ok.calls.map(([n]) => n)).toEqual(["dialStart", "dialDone"]);

    const bad = recording();
    const reason = new Error("stop");
    await expect(
      dialFileTransfer("h", 1, KEY, { signal: AbortSignal.abort(reason), trace: bad.trace }),
    ).rejects.toBe(reason);
    expect(bad.calls.map(([n]) => n)).toEqual(["dialStart", "failed"]);
    expect(bad.calls[1]![1]).toMatchObject({ stage: FileTransferStage.Dial, error: reason });

    for (const [, info] of [...ok.calls, ...bad.calls]) {
      expect(JSON.stringify(info, (_, v) => (v instanceof Error ? v.message : v))).not.toContain(
        KEY,
      );
    }

    // Throwing/rejecting hooks must not fail the transfer.
    const rethrown: Array<() => void> = [];
    const spy = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((task) => {
      rethrown.push(task);
    });
    const boom = new Error("hook boom");
    const rejection = new Error("hook rejection");
    try {
      await uploadFileData("h", infoOf(100 * 1024), new Uint8Array(100 * 1024), {
        dialer: async () => memoryStream({ closeAfterBytes: KEY.length + 100 * 1024 }).stream,
        trace: {
          dialStart: () => {
            throw boom;
          },
          progress: () => {
            throw boom;
          },
          // oxlint-disable-next-line typescript/no-misused-promises -- rejecting hook under test
          done: async () => {
            throw rejection;
          },
        },
      });
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      spy.mockRestore();
    }
    const errors: unknown[] = [];
    for (const task of rethrown) {
      try {
        task();
      } catch (error) {
        errors.push(error);
      }
    }
    expect(errors.filter((e) => e === boom).length).toBeGreaterThanOrEqual(2);
    expect(errors).toContain(rejection);

    // Mutating trace after call start has no effect.
    const mutableTrace: { done?: () => void } = {};
    const pending = uploadFileData("h", infoOf(1), enc.encode("x"), {
      dialer: async () => memoryStream({ closeAfterBytes: KEY.length + 1 }).stream,
      trace: mutableTrace,
    });
    mutableTrace.done = () => {
      throw new Error("must not run");
    };
    await expect(pending).resolves.toBeUndefined();
  });

  it("works with a PassThrough wrapped via fromNodeSocket", async () => {
    const pt = new PassThrough();
    const opened = await dialFileTransfer("h", 1, "k", {
      dialer: async () => fromNodeSocket(pt),
    });
    expect(opened).toBeDefined();
    opened.close();
  });
});
