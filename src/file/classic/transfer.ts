/**
 * Classic file transfer data plane over Web Streams.
 *
 * Negotiating a transfer is a control command (`initFileUpload`,
 * `initFileDownload`); the bytes then move over a separate TCP connection to
 * the server's file transfer port, authenticated by writing the transfer key.
 */

import type { ByteSink, ByteSource } from "@honeybbq/teamspeak";
import { FileTransferError } from "./errors.js";
import type { FileDownloadInfo, FileUploadInfo } from "./ids.js";
// Wave 3: switch to "#file-dialer"
import { defaultFileTransferDialer } from "./node-dialer.js";
import { FileTransferStage } from "./types.js";
import type { FileTransferOptions, FileTransferStream, FileTransferTrace } from "./types.js";
import { abortable, callHook, formatHostPort, isReadableStream } from "./util.js";

const textEncoder = new TextEncoder();

/** How long dialing and writing the key may take before failing, unless a signal says otherwise. */
const DIAL_TIMEOUT_MS = 10_000;

/** How long a transfer may go without moving a byte, unless `idleTimeoutMs` says otherwise. */
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

/** How many bytes move between two calls of the `progress` hook, at least. */
const PROGRESS_STEP_BYTES = 64 * 1024;

/** Chunk size used when streaming an in-memory `Uint8Array` so progress is incremental. */
const UPLOAD_CHUNK_BYTES = 64 * 1024;

/** Maximum TCP port number. */
const MAX_PORT = 65535;

/**
 * Internal out-parameter allowing high-level helpers to observe whether a
 * transfer failed during `dial` (safe to `ftstop` within 5 s) or `transfer`
 * (never `ftstop`), without WeakSet error sniffing.
 */
export interface TransferFailureState {
  failedStage: FileTransferStage | undefined;
}

/** Validate `idleTimeoutMs` and return the effective limit in milliseconds. */
export function validateIdleTimeoutMs(idleTimeoutMs: number | undefined): number {
  const limitMs = idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  if (!Number.isFinite(limitMs) || limitMs < 0) {
    throw new RangeError("idleTimeoutMs must be a finite number of milliseconds, 0 or more");
  }
  return limitMs;
}

/** What a transfer's hooks share: the trace, when the call began, and what has moved. */
interface TransferTrace {
  readonly trace: FileTransferTrace | undefined;
  readonly startedAt: number;
  bytes: number;
}

/**
 * Watches a transfer for going idle. `touch()` resets the timer whenever a byte
 * moves; when none does for the whole limit, `signal` aborts with a
 * `TimeoutError`. Uses only standard `setTimeout`/`clearTimeout` (no Node
 * `Timeout.refresh`).
 */
interface IdleGuard {
  readonly signal: AbortSignal;
  readonly limitMs: number;
  touch(): void;
  stop(): void;
}

function newIdleGuard(options: FileTransferOptions): IdleGuard {
  const limitMs = validateIdleTimeoutMs(options.idleTimeoutMs);
  const controller = new AbortController();
  if (limitMs === 0) {
    return { signal: controller.signal, limitMs, touch() {}, stop() {} };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    timer = setTimeout(
      () => controller.abort(new DOMException(`no data moved for ${limitMs} ms`, "TimeoutError")),
      limitMs,
    );
  };
  arm();
  return {
    signal: controller.signal,
    limitMs,
    touch() {
      if (timer !== undefined) clearTimeout(timer);
      if (!controller.signal.aborted) arm();
    },
    stop() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}

/** The error a transfer fails with when `idle` expired, else `error` as it is. */
function idleOr(idle: IdleGuard, error: unknown): unknown {
  if (!idle.signal.aborted) return error;
  return new FileTransferError(`file transfer stalled: no data moved for ${idle.limitMs} ms`, {
    cause: idle.signal.reason,
  });
}

function newTransferTrace(options: FileTransferOptions): TransferTrace {
  return {
    trace: options.trace === undefined ? undefined : { ...options.trace },
    startedAt: performance.now(),
    bytes: 0,
  };
}

function reportFailed(t: TransferTrace, error: unknown, stage: FileTransferStage): void {
  callHook(t.trace?.failed, t.trace, () => ({
    error,
    bytes: t.bytes,
    durationMs: performance.now() - t.startedAt,
    stage,
  }));
}

/**
 * Dial the file transfer port, returning an open stream before the transfer
 * key is written. Any error thrown here is structurally pre-connect
 * (`stage: "dial"`).
 */
async function openStream(
  host: string,
  port: number,
  options: FileTransferOptions,
  t: TransferTrace,
  idle: IdleGuard,
  dialTimeout: AbortSignal,
): Promise<FileTransferStream> {
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw new FileTransferError(`the file transfer port is ${String(port)}, not 1 to ${MAX_PORT}`);
  }
  const { signal } = options;
  const dialSignal = AbortSignal.any(
    signal ? [signal, dialTimeout, idle.signal] : [dialTimeout, idle.signal],
  );
  const addr = formatHostPort(host, port);
  callHook(t.trace?.dialStart, t.trace, () => ({ addr }));
  signal?.throwIfAborted();

  const dialer = options.dialer ?? defaultFileTransferDialer;
  const dialPromise = dialer(host, port, { signal: dialSignal });
  try {
    return await abortable(dialPromise, dialSignal);
  } catch (error) {
    // If a custom dialer ignores the abort signal and resolves late, close the
    // leaked stream rather than leaving a dangling socket open.
    dialPromise.then(
      (leaked) => {
        try {
          leaked.close();
        } catch {
          // Best-effort cleanup of a late-resolved dial.
        }
      },
      () => {},
    );
    if (dialTimeout.aborted && error === dialTimeout.reason) {
      throw new FileTransferError("file transfer connection timed out", { cause: error });
    }
    if (signal?.aborted || idle.signal.aborted) throw error;
    if (error instanceof FileTransferError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new FileTransferError(`file transfer connection failed: ${message}`, { cause: error });
  }
}

/**
 * Write the transfer key over an already-open stream and fire `dialDone`.
 * Failures here occur after the connection opened (`stage: "transfer"`).
 */
async function sendTransferKey(
  stream: FileTransferStream,
  host: string,
  port: number,
  key: string,
  options: FileTransferOptions,
  t: TransferTrace,
  idle: IdleGuard,
  dialTimeout: AbortSignal,
): Promise<void> {
  idle.touch();
  const { signal } = options;
  const keySignal = AbortSignal.any(
    signal ? [signal, dialTimeout, idle.signal] : [dialTimeout, idle.signal],
  );
  const writer = stream.writable.getWriter();
  try {
    const writePromise = writer.write(textEncoder.encode(key));
    writePromise.catch(() => {});
    await abortable(writePromise, keySignal);
  } catch (error) {
    if (dialTimeout.aborted && error === dialTimeout.reason) {
      throw new FileTransferError("file transfer connection timed out", { cause: error });
    }
    if (signal?.aborted || idle.signal.aborted) throw error;
    if (error instanceof FileTransferError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new FileTransferError(`failed to send transfer key: ${message}`, { cause: error });
  } finally {
    writer.releaseLock();
  }
  idle.touch();
  const addr = formatHostPort(host, port);
  callHook(t.trace?.dialDone, t.trace, () => ({
    addr,
    localAddr: stream.localAddr ?? "",
    durationMs: performance.now() - t.startedAt,
  }));
}

/**
 * Open a connection to the file transfer port and send the transfer key.
 * The caller owns the returned {@link FileTransferStream} and must call
 * `stream.close()` when done.
 */
export async function dialFileTransfer(
  host: string,
  port: number,
  key: string,
  options: FileTransferOptions = {},
): Promise<FileTransferStream> {
  const t = newTransferTrace(options);
  const idle = newIdleGuard(options);
  const dialTimeout = AbortSignal.timeout(DIAL_TIMEOUT_MS);
  try {
    let stream: FileTransferStream;
    try {
      stream = await openStream(host, port, options, t, idle, dialTimeout);
    } catch (error) {
      const failure = idleOr(idle, error);
      reportFailed(t, failure, FileTransferStage.Dial);
      throw failure;
    }
    try {
      await sendTransferKey(stream, host, port, key, options, t, idle, dialTimeout);
    } catch (error) {
      stream.close();
      const failure = idleOr(idle, error);
      reportFailed(t, failure, FileTransferStage.Transfer);
      throw failure;
    }
    return stream;
  } finally {
    idle.stop();
  }
}

/**
 * How many bytes a negotiated transfer moves: the file's size less the
 * position it starts from.
 */
function bytesToMove(size: bigint, seekPosition: bigint): number {
  if (seekPosition < 0n || seekPosition > size) {
    throw new FileTransferError(
      `the transfer starts at ${seekPosition}, outside a file of ${size} bytes`,
    );
  }
  return Number(size - seekPosition);
}

/** Run a transfer's dial, key-write, and data phases, reporting trace events. */
async function runTransfer(
  host: string,
  port: number,
  key: string,
  total: number,
  options: FileTransferOptions,
  move: (
    stream: FileTransferStream,
    t: TransferTrace,
    idle: IdleGuard,
    signal: AbortSignal,
  ) => Promise<void>,
  failureState?: TransferFailureState,
): Promise<void> {
  const t = newTransferTrace(options);
  const idle = newIdleGuard(options);
  const dialTimeout = AbortSignal.timeout(DIAL_TIMEOUT_MS);
  try {
    let stream: FileTransferStream;
    try {
      stream = await openStream(host, port, options, t, idle, dialTimeout);
    } catch (error) {
      const failure = idleOr(idle, error);
      if (failureState !== undefined) failureState.failedStage = FileTransferStage.Dial;
      reportFailed(t, failure, FileTransferStage.Dial);
      throw failure;
    }
    try {
      await sendTransferKey(stream, host, port, key, options, t, idle, dialTimeout);
      const signal = options.signal ? AbortSignal.any([options.signal, idle.signal]) : idle.signal;
      await move(stream, t, idle, signal);
    } catch (error) {
      const failure = idleOr(idle, error);
      if (failureState !== undefined) failureState.failedStage = FileTransferStage.Transfer;
      reportFailed(t, failure, FileTransferStage.Transfer);
      throw failure;
    } finally {
      // The server ends a completed transfer and a failed one is abandoned
      // here; either way tear down the transport unconditionally.
      stream.close();
    }
  } finally {
    idle.stop();
  }
  const bytes = t.bytes;
  callHook(t.trace?.progress, t.trace, () => ({ bytes, total }));
  callHook(t.trace?.done, t.trace, () => ({
    bytes,
    durationMs: performance.now() - t.startedAt,
  }));
}

/** Iterate chunks of any {@link ByteSource}, cleaning up readers/iterators on error or abort. */
async function forEachSourceChunk(
  data: ByteSource,
  signal: AbortSignal,
  onChunk: (chunk: Uint8Array) => Promise<void>,
): Promise<void> {
  if (data instanceof Uint8Array) {
    for (let at = 0; at < data.byteLength; at += UPLOAD_CHUNK_BYTES) {
      signal.throwIfAborted();
      await onChunk(data.subarray(at, at + UPLOAD_CHUNK_BYTES));
    }
    return;
  }
  if (data instanceof Blob || isReadableStream(data)) {
    const readable = data instanceof Blob ? data.stream() : data;
    const reader = readable.getReader();
    let finished = false;
    try {
      for (;;) {
        const readPromise = reader.read();
        readPromise.catch(() => {});
        const { done, value } = await abortable(readPromise, signal);
        if (done) {
          finished = true;
          return;
        }
        await onChunk(value);
      }
    } catch (error) {
      if (!finished) {
        await reader.cancel(error).catch(() => {});
      }
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  const iterator = data[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      const nextPromise = iterator.next();
      nextPromise.catch(() => {});
      const { done, value } = await abortable(nextPromise, signal);
      if (done) {
        finished = true;
        return;
      }
      await onChunk(value);
    }
  } catch (error) {
    if (!finished) {
      await iterator.return?.().catch(() => {});
    }
    throw error;
  }
}

/** Write one chunk to the transfer stream, wrapping transport errors as `FileTransferError`. */
async function writeToTransport(
  writer: WritableStreamDefaultWriter<Uint8Array>,
  chunk: Uint8Array,
  signal: AbortSignal,
): Promise<void> {
  try {
    const writePromise = writer.write(chunk);
    writePromise.catch(() => {});
    await abortable(writePromise, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof FileTransferError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new FileTransferError(`file transfer connection failed: ${message}`, { cause: error });
  }
}

/** Drain the readable side until the server closes the transfer connection (EOF). */
async function waitForServerClose(
  readable: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<void> {
  const reader = readable.getReader();
  let finished = false;
  try {
    for (;;) {
      const readPromise = reader.read();
      readPromise.catch(() => {});
      const { done } = await abortable(readPromise, signal);
      if (done) {
        finished = true;
        return;
      }
    }
  } catch (error) {
    if (!finished) {
      await reader.cancel(error).catch(() => {});
    }
    if (signal.aborted) throw error;
    if (error instanceof FileTransferError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new FileTransferError(`file transfer connection failed: ${message}`, { cause: error });
  } finally {
    reader.releaseLock();
  }
}

/** Internal upload runner accepting a {@link TransferFailureState} out-parameter. */
export async function runUploadFileData(
  host: string,
  info: FileUploadInfo,
  data: ByteSource,
  options: FileTransferOptions,
  failureState?: TransferFailureState,
): Promise<void> {
  const expected = bytesToMove(info.size, info.seekPosition);
  await runTransfer(
    host,
    info.port,
    info.fileTransferKey,
    expected,
    options,
    async (stream, t, idle, signal) => {
      let sent = 0;
      let reported = 0;
      const writer = stream.writable.getWriter();
      try {
        await forEachSourceChunk(data, signal, async (chunk) => {
          if (chunk.byteLength === 0) return;
          const room = expected - sent;
          if (chunk.byteLength > room) {
            if (room > 0) {
              await writeToTransport(writer, chunk.subarray(0, room), signal);
              sent = expected;
              t.bytes = sent;
              idle.touch();
            }
            throw new FileTransferError(
              `file transfer sent more than the declared ${expected} bytes`,
            );
          }
          await writeToTransport(writer, chunk, signal);
          sent += chunk.byteLength;
          t.bytes = sent;
          idle.touch();
          if (t.bytes - reported >= PROGRESS_STEP_BYTES) {
            reported = t.bytes;
            const bytes = t.bytes;
            callHook(t.trace?.progress, t.trace, () => ({ bytes, total: expected }));
          }
        });
        if (sent !== expected) {
          throw new FileTransferError(
            `file transfer ended after ${sent} of the declared ${expected} bytes`,
          );
        }
      } finally {
        // Deliberately releaseLock() without closing `stream.writable`: no
        // client TCP FIN may be sent before the server closes on its own.
        writer.releaseLock();
      }
      await waitForServerClose(stream.readable, signal);
    },
    failureState,
  );
}

/**
 * Upload `data` over a negotiated transfer. `data` is the file from
 * `info.seekPosition` on, and must give exactly the bytes left of
 * `info.size`: a source that gives fewer or more fails the transfer.
 *
 * Resolves once the server has closed the transfer connection, which it does
 * when it has received the file. Measured on TeamSpeak 3 3.13.8 and TeamSpeak 6
 * 6.0.0: the server closes about 200 ms after the last byte of a 100 000-byte
 * file, and at once after the declared size when more is sent. A connection
 * that closes before every byte is written, or that stays open for the idle
 * limit, fails the transfer.
 *
 * A close after the last byte is not proof that the file is stored: the server
 * sends nothing on the transfer connection, and over the voice protocol its
 * `notifystatusfiletransfer` comes only for a failure (2066 canceled, 2063
 * lost connection, 2052 more than declared), after the close, never for
 * success; over ServerQuery nothing comes. `uploadFile` therefore asks the
 * server for the file's size with `ftgetfileinfo` before it resolves.
 */
export async function uploadFileData(
  host: string,
  info: FileUploadInfo,
  data: ByteSource,
  options: FileTransferOptions = {},
): Promise<void> {
  await runUploadFileData(host, info, data, options);
}

/** Internal download runner accepting a {@link TransferFailureState} out-parameter. */
export async function runDownloadFileData(
  host: string,
  info: FileDownloadInfo,
  dest: ByteSink,
  options: FileTransferOptions,
  failureState?: TransferFailureState,
): Promise<void> {
  const expected = bytesToMove(info.size, info.seekPosition);
  await runTransfer(
    host,
    info.port,
    info.fileTransferKey,
    expected,
    options,
    async (stream, t, idle, signal) => {
      let received = 0;
      let reported = 0;
      const reader = stream.readable.getReader();
      const destWriter = dest.getWriter();
      let readFinished = false;
      try {
        for (;;) {
          let readResult: Awaited<ReturnType<typeof reader.read>>;
          try {
            const readPromise = reader.read();
            readPromise.catch(() => {});
            readResult = await abortable(readPromise, signal);
          } catch (error) {
            if (signal.aborted) throw error;
            if (error instanceof FileTransferError) throw error;
            const message = error instanceof Error ? error.message : String(error);
            throw new FileTransferError(`file transfer connection failed: ${message}`, {
              cause: error,
            });
          }

          if (readResult.done) {
            readFinished = true;
            break;
          }

          const chunk = readResult.value;
          if (chunk.byteLength === 0) continue;

          const room = expected - received;
          if (chunk.byteLength > room) {
            if (room > 0) {
              const partial = chunk.subarray(0, room);
              const writePromise = destWriter.write(partial);
              writePromise.catch(() => {});
              await abortable(writePromise, signal);
              received = expected;
              t.bytes = received;
              idle.touch();
            }
            throw new FileTransferError(
              `file transfer sent more than the announced ${expected} bytes`,
            );
          }

          const writePromise = destWriter.write(chunk);
          writePromise.catch(() => {});
          await abortable(writePromise, signal);

          received += chunk.byteLength;
          t.bytes = received;
          idle.touch();
          if (t.bytes - reported >= PROGRESS_STEP_BYTES) {
            reported = t.bytes;
            const bytes = t.bytes;
            callHook(t.trace?.progress, t.trace, () => ({ bytes, total: expected }));
          }
        }

        if (received !== expected) {
          throw new FileTransferError(
            `file transfer ended after ${received} of the announced ${expected} bytes`,
          );
        }
      } catch (error) {
        if (!readFinished) {
          await reader.cancel(error).catch(() => {});
        }
        throw error;
      } finally {
        reader.releaseLock();
        // Deliberately releaseLock() without closing or aborting `dest`: the
        // caller owns the sink and may pass it to multiple sequential downloads.
        destWriter.releaseLock();
      }
    },
    failureState,
  );
}

/**
 * Download a negotiated transfer into `dest`. Resolves once the file is
 * written; `dest` is never closed or aborted, so one `ByteSink` may receive
 * multiple sequential downloads.
 *
 * A download from `info.seekPosition` brings the bytes from there to the end
 * of the file: measured on TeamSpeak 3 3.13.8 and TeamSpeak 6 6.0.0, a
 * `seekpos` of 40 000 on a 100 000-byte file is answered with the whole size
 * and then 60 000 bytes.
 */
export async function downloadFileData(
  host: string,
  info: FileDownloadInfo,
  dest: ByteSink,
  options: FileTransferOptions = {},
): Promise<void> {
  await runDownloadFileData(host, info, dest, options);
}
