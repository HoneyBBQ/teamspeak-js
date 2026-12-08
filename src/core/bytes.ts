/**
 * Standard Web byte stream primitives shared across transfer modules.
 *
 * Uses only ES2022 and Web Streams / Blob globals — no `node:*` imports and no
 * `Buffer` — so `@honeybbq/teamspeak` runs in any JavaScript runtime.
 */

/**
 * Binary data accepted by upload helpers: a byte array, a Web `Blob`, a Web
 * `ReadableStream<Uint8Array>`, or any `AsyncIterable<Uint8Array>` (including
 * a Node.js `fs.ReadStream` or `stream.Readable`).
 */
export type ByteSource = Uint8Array | Blob | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

/** Binary destination accepted by streaming download helpers. */
export type ByteSink = WritableStream<Uint8Array>;

/**
 * Adapt a Node.js `Writable` (or any structural equivalent with `write`,
 * `once` and `off`) to a Web `WritableStream<Uint8Array>` with zero `node:*`
 * dependencies.
 *
 * Honours backpressure by waiting for `"drain"` whenever `write()` returns
 * `false`, rejects on `"error"` or premature `"close"`, and removes its event
 * listeners on completion or abort. Closing the returned `WritableStream`
 * deliberately does not call `stream.end()`, so one underlying Node `Writable`
 * can receive multiple sequential transfers.
 */
export function fromNodeWritable(stream: {
  write(chunk: Uint8Array, callback?: (error?: Error | null) => void): boolean;
  once(event: "drain" | "close", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  off(event: "drain" | "close", listener: () => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
}): WritableStream<Uint8Array> {
  let failure: Error | undefined;
  let settled = false;
  let errorFired = false;
  let closeFired = false;
  let wakeDrain: ((error?: Error) => void) | undefined;
  let sinkController: WritableStreamDefaultController | undefined;

  const detachClose = (): void => {
    if (!closeFired) {
      closeFired = true;
      stream.off("close", onClose);
    }
  };

  const detachError = (): void => {
    if (!errorFired) {
      errorFired = true;
      stream.off("error", onError);
    }
  };

  const fail = (error: Error, fromErrorEvent: boolean): void => {
    if (fromErrorEvent) errorFired = true;
    if (settled) return;
    detachClose();
    if (failure !== undefined) return;
    failure = error;
    const wake = wakeDrain;
    wakeDrain = undefined;
    if (wake !== undefined) {
      wake(error);
    } else {
      sinkController?.error(error);
    }
  };

  const onError = (error: Error): void => {
    fail(error, true);
  };

  const onClose = (): void => {
    closeFired = true;
    detachError();
    fail(new Error("Underlying writable stream closed prematurely"), false);
  };

  return new WritableStream<Uint8Array>({
    start(controller) {
      sinkController = controller;
      stream.once("error", onError);
      stream.once("close", onClose);
    },
    write(chunk, controller) {
      if (failure !== undefined) return Promise.reject(failure);

      let ok: boolean;
      try {
        ok = stream.write(chunk, (error) => {
          if (error) fail(error, false);
        });
      } catch (error) {
        settled = true;
        detachClose();
        detachError();
        throw error;
      }

      if (failure !== undefined) return Promise.reject(failure);
      if (ok) return Promise.resolve();

      return new Promise<void>((resolve, reject) => {
        const { signal } = controller;
        const cleanup = (): void => {
          wakeDrain = undefined;
          stream.off("drain", onDrain);
          signal.removeEventListener("abort", onAbort);
        };
        const onDrain = (): void => {
          cleanup();
          resolve();
        };
        const onAbort = (): void => {
          cleanup();
          settled = true;
          detachClose();
          detachError();
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error("Writable stream aborted", { cause: signal.reason }),
          );
        };
        wakeDrain = (error?: Error): void => {
          cleanup();
          if (error !== undefined) reject(error);
          else resolve();
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        stream.once("drain", onDrain);
      });
    },
    close() {
      settled = true;
      detachClose();
      detachError();
      if (failure !== undefined) throw failure;
      // Deliberately do not call stream.end() so a single Node Writable can
      // receive multiple sequential transfers.
    },
    abort() {
      settled = true;
      detachClose();
      detachError();
    },
  });
}
