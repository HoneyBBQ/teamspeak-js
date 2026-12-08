import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { fromNodeWritable, type ByteSink, type ByteSource } from "./bytes.js";

class MockNodeWritable extends EventEmitter {
  readonly chunks: Uint8Array[] = [];
  readonly end = vi.fn<() => void>();
  writeReturn = true;
  writeImpl?: (chunk: Uint8Array, callback?: (error?: Error | null) => void) => boolean;

  write(chunk: Uint8Array, callback?: (error?: Error | null) => void): boolean {
    if (this.writeImpl) return this.writeImpl(chunk, callback);
    this.chunks.push(chunk);
    return this.writeReturn;
  }
}

describe("fromNodeWritable", () => {
  it("writes chunks in order, leaves the underlying stream open on close, and cleans up listeners", async () => {
    const mock = new MockNodeWritable();

    const sink1: ByteSink = fromNodeWritable(mock);
    const writer1 = sink1.getWriter();
    await writer1.write(new Uint8Array([1, 2]));
    await writer1.write(new Uint8Array([3, 4]));
    await writer1.close();

    expect(mock.end).not.toHaveBeenCalled();
    expect(mock.listenerCount("drain")).toBe(0);
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);

    // One underlying Writable can receive multiple sequential downloads.
    const sink2: ByteSink = fromNodeWritable(mock);
    const writer2 = sink2.getWriter();
    await writer2.write(new Uint8Array([5, 6]));
    await writer2.close();

    expect(mock.end).not.toHaveBeenCalled();
    expect(mock.chunks).toEqual([
      new Uint8Array([1, 2]),
      new Uint8Array([3, 4]),
      new Uint8Array([5, 6]),
    ]);
    expect(mock.listenerCount("drain")).toBe(0);
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);
  });

  it("waits for drain on backpressure and cleans up listeners afterwards", async () => {
    const mock = new MockNodeWritable();
    mock.writeReturn = false;

    const sink = fromNodeWritable(mock);
    const writer = sink.getWriter();
    let settled = false;
    const writePromise = writer.write(new Uint8Array([9, 8, 7])).then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);
    expect(mock.listenerCount("drain")).toBe(1);

    mock.emit("drain");
    await writePromise;
    expect(settled).toBe(true);
    expect(mock.listenerCount("drain")).toBe(0);

    await writer.close();
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);
  });

  it("rejects a backpressured write when the stream emits error and cleans up listeners", async () => {
    const mock = new MockNodeWritable();
    mock.writeReturn = false;

    const sink = fromNodeWritable(mock);
    const writer = sink.getWriter();
    const boom = new Error("disk full");

    const writePromise = writer.write(new Uint8Array([1]));
    mock.emit("error", boom);

    await expect(writePromise).rejects.toBe(boom);
    expect(mock.listenerCount("drain")).toBe(0);
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);
  });

  it("rejects a backpressured write when the stream closes prematurely and cleans up listeners", async () => {
    const mock = new MockNodeWritable();
    mock.writeReturn = false;

    const sink = fromNodeWritable(mock);
    const writer = sink.getWriter();

    const writePromise = writer.write(new Uint8Array([1]));
    mock.emit("close");

    await expect(writePromise).rejects.toThrow("closed prematurely");
    expect(mock.listenerCount("drain")).toBe(0);
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);
  });

  it("errors the sink when error or close arrives between writes", async () => {
    const errMock = new MockNodeWritable();
    const errWriter = fromNodeWritable(errMock).getWriter();
    await errWriter.write(new Uint8Array([1]));
    const boom = new Error("broken pipe");
    errMock.emit("error", boom);
    await expect(errWriter.write(new Uint8Array([2]))).rejects.toBe(boom);
    await expect(errWriter.closed).rejects.toBe(boom);
    expect(errMock.listenerCount("error")).toBe(0);
    expect(errMock.listenerCount("close")).toBe(0);

    const closeMock = new MockNodeWritable();
    const closeWriter = fromNodeWritable(closeMock).getWriter();
    await closeWriter.write(new Uint8Array([1]));
    closeMock.emit("close");
    await expect(closeWriter.write(new Uint8Array([2]))).rejects.toThrow("closed prematurely");
    await expect(closeWriter.closed).rejects.toThrow("closed prematurely");
    expect(closeMock.listenerCount("error")).toBe(0);
    expect(closeMock.listenerCount("close")).toBe(0);
  });

  it("unblocks a backpressured write on abort and cleans up all listeners", async () => {
    const mock = new MockNodeWritable();
    mock.writeReturn = false;

    const sink = fromNodeWritable(mock);
    const writer = sink.getWriter();
    const reason = new Error("cancelled");

    const writePromise = writer.write(new Uint8Array([1, 2, 3]));
    const abortPromise = writer.abort(reason);

    await expect(writePromise).rejects.toBe(reason);
    await abortPromise;
    expect(mock.end).not.toHaveBeenCalled();
    expect(mock.listenerCount("drain")).toBe(0);
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);
  });

  it("cleans up listeners when abort is called while idle", async () => {
    const mock = new MockNodeWritable();
    const sink = fromNodeWritable(mock);
    const writer = sink.getWriter();
    await writer.write(new Uint8Array([1]));
    await writer.abort(new Error("done"));

    expect(mock.end).not.toHaveBeenCalled();
    expect(mock.listenerCount("drain")).toBe(0);
    expect(mock.listenerCount("error")).toBe(0);
    expect(mock.listenerCount("close")).toBe(0);
  });

  it("propagates synchronous write throws and synchronous error events", async () => {
    const throwMock = new MockNodeWritable();
    const syncErr = new Error("sync throw");
    throwMock.writeImpl = () => {
      throw syncErr;
    };
    const w1 = fromNodeWritable(throwMock).getWriter();
    await expect(w1.write(new Uint8Array([1]))).rejects.toBe(syncErr);
    expect(throwMock.listenerCount("error")).toBe(0);
    expect(throwMock.listenerCount("close")).toBe(0);

    const emitMock = new MockNodeWritable();
    const emitErr = new Error("sync emit");
    emitMock.writeImpl = () => {
      emitMock.emit("error", emitErr);
      return false;
    };
    const w2 = fromNodeWritable(emitMock).getWriter();
    await expect(w2.write(new Uint8Array([1]))).rejects.toBe(emitErr);
    expect(emitMock.listenerCount("drain")).toBe(0);
    expect(emitMock.listenerCount("error")).toBe(0);
    expect(emitMock.listenerCount("close")).toBe(0);
  });

  it("works end-to-end with real Node Writable streams including backpressure and errors", async () => {
    // 1. Backpressure through a real Node Writable with tiny highWaterMark.
    const received: Uint8Array[] = [];
    let ended = false;
    const slow = new Writable({
      highWaterMark: 4,
      write(chunk: Uint8Array, _encoding, callback) {
        received.push(new Uint8Array(chunk));
        setTimeout(callback, 5);
      },
      final(callback) {
        ended = true;
        callback();
      },
    });

    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4, 5, 6]));
        controller.enqueue(new Uint8Array([7, 8, 9, 10]));
        controller.close();
      },
    });
    const byteSource: ByteSource = source;
    expect(byteSource).toBe(source);

    await source.pipeTo(fromNodeWritable(slow));
    // Must not have called end().
    expect(ended).toBe(false);
    expect(slow.writableEnded).toBe(false);
    expect(slow.listenerCount("drain")).toBe(0);
    expect(slow.listenerCount("error")).toBe(0);
    expect(slow.listenerCount("close")).toBe(0);

    // Flush the underlying Writable after verifying it stayed open.
    await new Promise<void>((resolve) => slow.end(resolve));
    expect(ended).toBe(true);
    expect(received).toEqual([new Uint8Array([1, 2, 3, 4, 5, 6]), new Uint8Array([7, 8, 9, 10])]);

    // 2. Failing real Node Writable must reject without triggering an unhandled error event.
    const failing = new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, callback) {
        setTimeout(() => callback(new Error("EIO")), 5);
      },
    });
    const writer = fromNodeWritable(failing).getWriter();
    await expect(writer.write(new Uint8Array([1, 2, 3]))).rejects.toThrow("EIO");
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(failing.listenerCount("error")).toBe(0);
    expect(failing.listenerCount("close")).toBe(0);

    // 3. Already-destroyed real Node Writable must reject instead of hanging.
    const dead = new PassThrough();
    dead.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const deadWriter = fromNodeWritable(dead).getWriter();
    await expect(deadWriter.write(new Uint8Array([1]))).rejects.toThrow();
  });
});
