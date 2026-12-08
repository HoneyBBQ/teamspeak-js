/**
 * Adapt a Node.js `net.Socket` or `stream.Duplex` (or any structural
 * equivalent) into a Web Streams {@link FileTransferStream} with zero `node:*`
 * imports.
 */

import type { FileTransferStream } from "./types.js";
import { formatHostPort } from "./util.js";

const textEncoder = new TextEncoder();

/** Bound buffered inbound socket data before pausing the underlying socket. */
const READABLE_HIGH_WATER_MARK = 256 * 1024;

/**
 * Adapt a Node.js `net.Socket` or `stream.Duplex` (or any structural
 * equivalent) into a {@link FileTransferStream} with zero `node:*` type or
 * runtime imports.
 *
 * Preserves TeamSpeak's classic file transfer half-close quirk: closing
 * `writable` never calls `socket.end()` (no client TCP FIN), because TeamSpeak
 * expects the client to wait for server EOF after the last uploaded byte.
 * Calling {@link FileTransferStream.close} tears down the underlying socket
 * via `socket.destroy()`.
 */
export function fromNodeSocket(socket: {
  write(chunk: Uint8Array, callback?: (error?: Error | null) => void): boolean;
  on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
  on(event: "end" | "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  once(event: "drain" | "end" | "close", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  off(event: "data", listener: (chunk: Uint8Array) => void): unknown;
  off(event: "drain" | "end" | "close", listener: () => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  destroy(error?: Error): unknown;
  readonly localAddress?: string | undefined;
  readonly localPort?: number | undefined;
  readonly readableEnded?: boolean | undefined;
  readonly destroyed?: boolean | undefined;
  readonly errored?: Error | null | undefined;
}): FileTransferStream {
  let closed = false;
  let closeFired = false;
  let socketError: Error | undefined;

  let readableController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let readableDone = false;
  let dataAttached = false;
  let endAttached = false;

  let writableController: WritableStreamDefaultController | undefined;
  let writableSettled = false;
  let abortPendingWrite: ((error: Error) => void) | undefined;

  const detachRead = (): void => {
    if (dataAttached) {
      dataAttached = false;
      socket.off("data", onData);
    }
    if (endAttached) {
      endAttached = false;
      socket.off("end", onEnd);
    }
  };

  const closeReadable = (): void => {
    if (readableDone) return;
    readableDone = true;
    detachRead();
    readableController?.close();
  };

  const errorReadable = (error: Error): void => {
    if (readableDone) return;
    readableDone = true;
    detachRead();
    readableController?.error(error);
  };

  const failWritable = (error: Error): void => {
    if (writableSettled) return;
    writableSettled = true;
    const fail = abortPendingWrite;
    abortPendingWrite = undefined;
    if (fail !== undefined) {
      fail(error);
    } else {
      writableController?.error(error);
    }
  };

  const onData = (raw: Uint8Array | string): void => {
    if (readableDone || closed) return;
    const chunk =
      typeof raw === "string"
        ? textEncoder.encode(raw)
        : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    readableController?.enqueue(chunk);
    if (
      readableController !== undefined &&
      readableController.desiredSize !== null &&
      readableController.desiredSize <= 0
    ) {
      socket.pause();
    }
  };

  const onEnd = (): void => {
    endAttached = false;
    closeReadable();
  };

  const onError = (error: Error): void => {
    if (closed) return;
    if (socketError === undefined) socketError = error;
    errorReadable(error);
    failWritable(error);
  };

  const onClose = (): void => {
    closeFired = true;
    detachRead();
    socket.off("error", onError);
    if (closed) return;
    if (socketError !== undefined) {
      errorReadable(socketError);
      failWritable(socketError);
    } else {
      closeReadable();
      failWritable(new Error("Underlying socket closed prematurely"));
    }
  };

  socket.on("error", onError);
  socket.once("close", onClose);

  const readable = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        readableController = controller;
        if (socket.errored !== undefined && socket.errored !== null) {
          errorReadable(socket.errored);
          return;
        }
        if (socket.readableEnded === true || socket.destroyed === true) {
          closeReadable();
          return;
        }
        dataAttached = true;
        endAttached = true;
        socket.on("data", onData);
        socket.once("end", onEnd);
      },
      pull() {
        if (!readableDone && !closed) {
          socket.resume();
        }
      },
      cancel() {
        readableDone = true;
        detachRead();
        socket.pause();
      },
    },
    {
      highWaterMark: READABLE_HIGH_WATER_MARK,
      size: (chunk) => chunk.byteLength,
    },
  );

  const writable = new WritableStream<Uint8Array>({
    start(controller) {
      writableController = controller;
    },
    write(chunk, controller) {
      const existingError = socketError ?? socket.errored ?? undefined;
      if (existingError !== undefined) return Promise.reject(existingError);
      if (closed) return Promise.reject(new Error("File transfer stream closed"));
      if (closeFired || socket.destroyed === true) {
        return Promise.reject(new Error("Underlying socket closed prematurely"));
      }

      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let cbDone = false;
        let drained = false;
        let drainAttached = false;
        const { signal } = controller;

        const cleanup = (): void => {
          abortPendingWrite = undefined;
          if (drainAttached) {
            drainAttached = false;
            socket.off("drain", onDrain);
          }
          signal.removeEventListener("abort", onAbort);
        };

        const finishOk = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };

        const finishErr = (error: Error): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };

        const maybeResolve = (): void => {
          if (cbDone && drained) finishOk();
        };

        const onDrain = (): void => {
          drainAttached = false;
          drained = true;
          maybeResolve();
        };

        const onAbort = (): void => {
          const reason =
            signal.reason instanceof Error
              ? signal.reason
              : new Error("Writable stream aborted", { cause: signal.reason });
          finishErr(reason);
        };

        if (signal.aborted) {
          onAbort();
          return;
        }

        abortPendingWrite = finishErr;
        signal.addEventListener("abort", onAbort, { once: true });

        let ok: boolean;
        try {
          ok = socket.write(chunk, (error) => {
            if (error) {
              finishErr(error);
              return;
            }
            cbDone = true;
            maybeResolve();
          });
        } catch (error) {
          finishErr(error instanceof Error ? error : new Error(String(error), { cause: error }));
          return;
        }

        if (settled) return;
        if (ok) {
          drained = true;
          maybeResolve();
        } else {
          drainAttached = true;
          socket.once("drain", onDrain);
        }
      });
    },
    close() {
      writableSettled = true;
      if (socketError !== undefined) throw socketError;
      // Deliberately do not call socket.end(): TeamSpeak's classic file
      // transfer protocol expects no client FIN before the server closes.
    },
    abort() {
      writableSettled = true;
    },
  });

  return {
    readable,
    writable,
    get localAddr(): string | undefined {
      if (
        typeof socket.localAddress === "string" &&
        socket.localAddress !== "" &&
        typeof socket.localPort === "number"
      ) {
        return formatHostPort(socket.localAddress, socket.localPort);
      }
      return undefined;
    },
    close(): void {
      if (closed) return;
      closed = true;
      detachRead();
      if (!writableSettled) {
        writableSettled = true;
        const fail = abortPendingWrite;
        abortPendingWrite = undefined;
        if (fail !== undefined) fail(new Error("File transfer stream closed"));
      }
      if (!readableDone) {
        readableDone = true;
        try {
          readableController?.close();
        } catch {
          // Stream was already closed or errored.
        }
      }
      if (closeFired) {
        socket.off("error", onError);
        socket.off("close", onClose);
        return;
      }
      // Keep `onError` (now a no-op because `closed === true`) until `"close"`
      // fires so any async teardown error from `destroy()` is never unhandled.
      socket.destroy();
      if (closeFired) {
        socket.off("error", onError);
        socket.off("close", onClose);
      }
    },
  };
}
