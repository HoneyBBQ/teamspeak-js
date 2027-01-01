import { createServer, connect, type Server, type Socket } from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultFileTransferDialer as fallbackDialer } from "./default-dialer.js";
import { FileTransferError } from "./errors.js";
import { defaultFileTransferDialer as nodeDialer } from "./node-dialer.js";
import { fromNodeSocket } from "./node-socket.js";

function deferred<T = void>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function listen(handle: (socket: Socket) => void, host = "127.0.0.1"): Promise<Server> {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    handle(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return server;
}

const serverPort = (server: Server): number => (server.address() as { port: number }).port;

describe("fromNodeSocket", () => {
  it("preserves TeamSpeak half-close quirk: never calls socket.end(), and close() calls destroy()", async () => {
    const written: Uint8Array[] = [];
    const duplex = new Duplex({
      read() {},
      write(chunk: Uint8Array, _encoding, callback) {
        written.push(new Uint8Array(chunk));
        callback();
      },
    });
    const endSpy = vi.spyOn(duplex, "end");

    const stream = fromNodeSocket(duplex);
    expect(stream.localAddr).toBeUndefined();

    const writer = stream.writable.getWriter();
    await writer.write(new Uint8Array([1, 2, 3]));
    await writer.close();
    writer.releaseLock();

    expect(endSpy).not.toHaveBeenCalled();
    expect(duplex.writableEnded).toBe(false);
    expect(written).toEqual([new Uint8Array([1, 2, 3])]);

    // Server sends response data and closes (EOF).
    duplex.push(new Uint8Array([4, 5]));
    duplex.push(null);

    const reader = stream.readable.getReader();
    const first = await reader.read();
    expect(first).toEqual({ done: false, value: new Uint8Array([4, 5]) });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();

    stream.close();
    stream.close(); // idempotent
    expect(duplex.destroyed).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(duplex.listenerCount("data")).toBe(0);
    expect(duplex.listenerCount("end")).toBe(0);
    expect(duplex.listenerCount("error")).toBe(0);
    expect(duplex.listenerCount("close")).toBe(0);
  });

  it("handles write backpressure via drain and reports localAddr for IPv4 and IPv6 sockets", async () => {
    const written: Uint8Array[] = [];
    let pendingCallback = deferred<() => void>();
    const slow = new Duplex({
      highWaterMark: 4,
      read() {},
      write(chunk: Uint8Array, _encoding, callback) {
        written.push(new Uint8Array(chunk));
        const current = pendingCallback;
        pendingCallback = deferred<() => void>();
        current.resolve(() => callback());
      },
    });
    const stream = fromNodeSocket(slow);
    const writer = stream.writable.getWriter();

    let firstDone = false;
    const firstCallback = pendingCallback.promise;
    const firstWrite = writer.write(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])).then(() => {
      firstDone = true;
    });
    const finishFirst = await firstCallback;
    await Promise.resolve();
    expect(firstDone).toBe(false);
    finishFirst();
    await firstWrite;
    expect(firstDone).toBe(true);

    const secondCallback = pendingCallback.promise;
    const secondWrite = writer.write(new Uint8Array([9, 10]));
    const finishSecond = await secondCallback;
    finishSecond();
    await secondWrite;

    writer.releaseLock();
    stream.close();
    expect(written).toEqual([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), new Uint8Array([9, 10])]);

    const ipv4 = Object.assign(new PassThrough(), { localAddress: "127.0.0.1", localPort: 45678 });
    expect(fromNodeSocket(ipv4).localAddr).toBe("127.0.0.1:45678");
    const ipv6 = Object.assign(new PassThrough(), { localAddress: "::1", localPort: 45678 });
    expect(fromNodeSocket(ipv6).localAddr).toBe("[::1]:45678");
  });

  it("propagates socket errors to both readable and writable without unhandled error crashes", async () => {
    const duplex = new Duplex({
      read() {},
      write() {
        // Deliberately pending so error wakes it.
      },
    });
    const stream = fromNodeSocket(duplex);
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();

    const writePromise = writer.write(new Uint8Array([1]));
    const readPromise = reader.read();
    const boom = new Error("ECONNRESET");
    duplex.destroy(boom);

    await expect(writePromise).rejects.toBe(boom);
    await expect(readPromise).rejects.toBe(boom);
    writer.releaseLock();
    reader.releaseLock();
    stream.close();

    // Also when the error arrives after socket.write() is already in flight.
    const writeStarted = deferred();
    const inflight = new Duplex({
      read() {},
      write() {
        writeStarted.resolve();
        // Deliberately never calls callback.
      },
    });
    const s2 = fromNodeSocket(inflight);
    const w2 = s2.writable.getWriter();
    const r2 = s2.readable.getReader();
    const pWrite = w2.write(new Uint8Array([2]));
    const pRead = r2.read();
    await writeStarted.promise;
    const lateErr = new Error("EPIPE");
    inflight.destroy(lateErr);
    await expect(pWrite).rejects.toBe(lateErr);
    await expect(pRead).rejects.toBe(lateErr);
    w2.releaseLock();
    r2.releaseLock();
    s2.close();
  });

  it("applies readable backpressure via pause and resume when unread data exceeds highWaterMark", async () => {
    const duplex = new Duplex({
      read() {},
      write(_c, _e, cb) {
        cb();
      },
    });
    const pauseSpy = vi.spyOn(duplex, "pause");
    const resumeSpy = vi.spyOn(duplex, "resume");

    const stream = fromNodeSocket(duplex);
    // Push > 256 KiB without a reader yet so desiredSize drops <= 0 and socket pauses.
    duplex.push(new Uint8Array(300 * 1024).fill(9));
    await new Promise((resolve) => setImmediate(resolve));

    expect(pauseSpy).toHaveBeenCalled();

    const reader = stream.readable.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(first.value?.byteLength).toBe(300 * 1024);

    // Next read invokes pull(), which resumes the underlying socket.
    const secondPromise = reader.read();
    await new Promise((resolve) => setImmediate(resolve));
    expect(resumeSpy).toHaveBeenCalled();

    duplex.push(null);
    expect(await secondPromise).toEqual({ done: true, value: undefined });
    reader.releaseLock();
    stream.close();
  });

  it("closes readable immediately for an already-destroyed socket and rejects writes", async () => {
    const dead = new PassThrough();
    dead.destroy();
    await new Promise((resolve) => setImmediate(resolve));

    const stream = fromNodeSocket(dead);
    const reader = stream.readable.getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();

    const writer = stream.writable.getWriter();
    await expect(writer.write(new Uint8Array([1]))).rejects.toThrow(/closed prematurely/);
    writer.releaseLock();
    stream.close();
  });

  it("works end-to-end over a real node:net TCP socket", async () => {
    const server = await listen((socket) => {
      socket.once("data", (chunk) => {
        socket.end(Buffer.concat([Buffer.from("echo:"), Buffer.from(chunk)]));
      });
    });

    const raw = connect({ host: "127.0.0.1", port: serverPort(server) });
    await new Promise<void>((resolve, reject) => {
      raw.once("connect", resolve);
      raw.once("error", reject);
    });
    const stream = fromNodeSocket(raw);
    expect(stream.localAddr).toMatch(/^127\.0\.0\.1:\d+$/);

    const writer = stream.writable.getWriter();
    await writer.write(new TextEncoder().encode("ping"));
    writer.releaseLock();

    const chunks: Uint8Array[] = [];
    const reader = stream.readable.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    reader.releaseLock();
    stream.close();

    expect(new TextDecoder().decode(Buffer.concat(chunks))).toBe("echo:ping");
    expect(raw.destroyed).toBe(true);
  });
});

describe("node-dialer and default-dialer", () => {
  it("nodeDialer resolves on connect, rejects with FileTransferError on refused port, and respects AbortSignal", async () => {
    const server = await listen((socket) => {
      socket.once("data", (chunk) => socket.end(chunk));
    });
    const port = serverPort(server);

    const stream = await nodeDialer("127.0.0.1", port);
    expect(stream.localAddr).toMatch(/^127\.0\.0\.1:\d+$/);
    const writer = stream.writable.getWriter();
    await writer.write(new Uint8Array([65, 66]));
    writer.releaseLock();
    const reader = stream.readable.getReader();
    const first = await reader.read();
    expect(first).toEqual({ done: false, value: new Uint8Array([65, 66]) });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
    stream.close();

    // Closed port -> FileTransferError
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const deadPort = serverPort(closed);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    await expect(nodeDialer("127.0.0.1", deadPort)).rejects.toBeInstanceOf(FileTransferError);

    // Pre-aborted signal -> rejects with signal.reason immediately
    const reason = new Error("aborted before dial");
    await expect(nodeDialer("127.0.0.1", port, { signal: AbortSignal.abort(reason) })).rejects.toBe(
      reason,
    );
  });

  it("default-dialer rejects with a clear FileTransferError instructing custom dialer injection", async () => {
    const err = await fallbackDialer("files.example", 30033).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileTransferError);
    expect((err as Error).message).toMatch(/custom dialer/i);
  });
});
