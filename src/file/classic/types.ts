/**
 * Narrow client ports, Web Streams transport contracts, tracing types, and
 * option shapes for classic TeamSpeak file transfer.
 */

import type { CommandExecutor, UID } from "@honeybbq/teamspeak";

/**
 * Narrow client port accepted by classic file transfer helpers and
 * {@link FileTransfer}.
 *
 * Satisfied by both a voice `Client` and a TCP/SSH `QueryClient`, as well as
 * any custom `CommandExecutor` (passing `options.host` when `remoteHost` is
 * unset).
 */
export interface FileClient extends CommandExecutor {
  /**
   * The resolved peer host for the file transfer TCP port, with no port and no
   * IPv6 brackets (for example `"127.0.0.1"` or `"::1"`). `undefined` when
   * disconnected or over a transport with no peer TCP host (such as WebQuery).
   */
  readonly remoteHost?: string | undefined;
}

/**
 * A {@link FileClient} that owns an identity on the server, needed by
 * `uploadAvatar` to verify where the server stored the uploaded avatar file.
 */
export interface AvatarOwnerClient extends FileClient {
  /** This client's unique identifier (`client_unique_identifier`). */
  readonly uid: UID;
}

/**
 * A connected full-duplex byte stream to the server's file transfer port, built
 * on standard Web Streams so classic file transfer works across Node.js, Deno,
 * Bun, Cloudflare Workers, and custom proxies with zero `node:*` types.
 */
export interface FileTransferStream {
  /** Bytes sent by the server on the file transfer connection. */
  readonly readable: ReadableStream<Uint8Array>;
  /**
   * Bytes written to the server on the file transfer connection.
   *
   * Uploads write the transfer key and file bytes and then release the writer
   * lock without closing `writable` (no client TCP FIN), waiting for server
   * EOF on `readable` before calling {@link FileTransferStream.close}.
   */
  readonly writable: WritableStream<Uint8Array>;
  /** The local endpoint as `host:port`, if known; `undefined` otherwise. */
  readonly localAddr?: string | undefined;
  /** Destroy the underlying transport and release its resources. */
  close(): void;
}

/**
 * Opens a connected {@link FileTransferStream} to the server's classic file
 * transfer port (`host:port`).
 *
 * A rejection from the dialer structurally indicates a pre-connect failure
 * (`stage: "dial"`, before the transfer key is written), allowing high-level
 * helpers to safely cancel the negotiated transfer with `ftstop` within the
 * server's expiry guard window.
 */
export type FileTransferDialer = (
  host: string,
  port: number,
  options?: { readonly signal?: AbortSignal | undefined },
) => Promise<FileTransferStream>;

/** Where a failed transfer failed. */
export const FileTransferStage = {
  /** Reaching the transfer port, before the connection opened. */
  Dial: "dial",
  /** After the connection opened, while the key or the file moved. */
  Transfer: "transfer",
} as const;
Object.freeze(FileTransferStage);
/** One of {@link FileTransferStage}. */
export type FileTransferStage = (typeof FileTransferStage)[keyof typeof FileTransferStage];

/** The file transfer port is about to be dialled. */
export interface FileTransferDialStartInfo {
  /** The `host:port` being dialled. */
  readonly addr: string;
}

/** The connection is open and the transfer key has been sent. */
export interface FileTransferDialDoneInfo {
  /** The `host:port` dialled. */
  readonly addr: string;
  /** The local socket's `host:port`; empty when the stream does not say. */
  readonly localAddr: string;
  /** Milliseconds since `dialStart`. */
  readonly durationMs: number;
}

/** Data has moved. */
export interface FileTransferProgressInfo {
  /** The bytes moved so far. */
  readonly bytes: number;
  /** The bytes the transfer will move, as the negotiation fixed them. */
  readonly total: number;
}

/** The transfer succeeded. */
export interface FileTransferDoneInfo {
  /** The bytes moved. */
  readonly bytes: number;
  /** Milliseconds since `dialStart`. */
  readonly durationMs: number;
}

/** The transfer failed. */
export interface FileTransferFailedInfo {
  /** Why: the error the transfer function rejects with. */
  readonly error: unknown;
  /** The bytes moved before it failed. */
  readonly bytes: number;
  /** Milliseconds since `dialStart`. */
  readonly durationMs: number;
  /** Whether the failure came while dialling or after the connection opened. */
  readonly stage: FileTransferStage;
}

/**
 * Hooks that observe one file transfer. Every hook is optional, and none ever
 * sees the transfer key.
 *
 * A hook runs synchronously on the task doing the transfer, and its return
 * value is ignored: a returned promise is not awaited. A hook that throws, or
 * whose promise rejects, is reported the way a throwing event listener is, and
 * the transfer goes on. Keep hooks quick.
 *
 * A call of `uploadFileData` or `downloadFileData` ends with exactly one of
 * `done` and `failed`; `dialFileTransfer` on its own reports `dialStart`, then
 * `dialDone` or `failed`.
 */
export interface FileTransferTrace {
  /** Before the file transfer port is dialled. */
  readonly dialStart?: ((info: FileTransferDialStartInfo) => void) | undefined;
  /** When the connection is open and the transfer key is sent. */
  readonly dialDone?: ((info: FileTransferDialDoneInfo) => void) | undefined;
  /** While data moves, at most once per 64 KiB, and once more at the end with the final count. */
  readonly progress?: ((info: FileTransferProgressInfo) => void) | undefined;
  /** When the transfer function is about to resolve. */
  readonly done?: ((info: FileTransferDoneInfo) => void) | undefined;
  /** When the transfer function is about to reject, a failed dial included. */
  readonly failed?: ((info: FileTransferFailedInfo) => void) | undefined;
}

/** Options for a file transfer's data phase. */
export interface FileTransferOptions {
  /** Abandons the transfer; it then rejects with the signal's reason. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Opens the connection instead of the runtime's default TCP dialer, to route
   * the transfer through a proxy, tunnel, or non-Node socket API.
   */
  readonly dialer?: FileTransferDialer | undefined;
  /**
   * Hooks called at each milestone of this transfer. The object is copied when
   * the call starts. See {@link FileTransferTrace}.
   */
  readonly trace?: FileTransferTrace | undefined;
  /**
   * The longest, in milliseconds, the transfer may go without moving a byte,
   * the write of the transfer key included. When it passes, the transfer
   * rejects with a {@link FileTransferError} whose `cause` is a `TimeoutError`
   * and the connection is closed. `undefined` means the default, 30 000;
   * `0` turns the limit off.
   */
  readonly idleTimeoutMs?: number | undefined;
}

/**
 * Default transfer options bound once at construction on a {@link FileTransfer}
 * session handle.
 *
 * Any field provided here applies to every transfer invoked through the handle
 * unless overridden in an individual call's options.
 */
export interface FileTransferDefaults {
  /** Custom dialer used instead of the runtime's default TCP dialer. */
  readonly dialer?: FileTransferDialer | undefined;
  /** Default host for the file transfer port, overriding `client.remoteHost`. */
  readonly host?: string | undefined;
  /** Default idle timeout in milliseconds (`0` disables it; `undefined` uses 30 000 ms). */
  readonly idleTimeoutMs?: number | undefined;
  /** Default maximum bytes held in memory for in-memory downloads (`undefined` uses 256 MiB). */
  readonly maxSize?: number | undefined;
  /** Default trace hooks observed on every transfer invoked through the handle. */
  readonly trace?: FileTransferTrace | undefined;
}
