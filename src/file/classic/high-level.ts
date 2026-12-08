/**
 * One-call classic file transfers, channel-0 avatar/icon transfers, and the
 * bound {@link FileTransfer} session handle.
 *
 * `initFileUpload` and `uploadFileData` (and their download counterparts) are
 * the two halves of a transfer; the helpers here run both over any
 * {@link FileClient} (a voice `Client` or a TCP/SSH `QueryClient`; WebQuery
 * refuses every file command with error 5120).
 *
 * A TeamSpeak 6 server whose extensions include `"s3"` keeps a separate store
 * in an S3 bucket which classic file transfer does not reach: use
 * `@honeybbq/teamspeak/file/s3` for S3 storage.
 */

import { ErrorCode, ServerError, asChannelID, iconIDOf, updateClient } from "@honeybbq/teamspeak";
import type {
  ByteSink,
  ByteSource,
  ChannelID,
  CommandExecutor,
  CommandOptions,
  IconID,
  UID,
} from "@honeybbq/teamspeak";
import {
  classicAvatarPath,
  classicIconPath,
  commandOptions,
  createDirectory,
  deleteFile,
  getFileInfo,
  initFileDownload,
  initFileUpload,
  listActiveTransfers,
  listFiles,
  listFilesRecursive,
  removeAvatar,
  removeIcon,
  renameFile,
  stopFileTransfer,
} from "./commands.js";
import type {
  ActiveTransfer,
  FileDownloadOptions,
  FileEntry,
  FileOptions,
  FileRenameOptions,
  FileTransferStopOptions,
  FileTreeEntry,
  FileTreeOptions,
  FileUploadOptions,
} from "./commands.js";
import { FileTransferError } from "./errors.js";
import type { ServerFileTransferID } from "./ids.js";
import { md5Hex } from "./md5.js";
import { runDownloadFileData, runUploadFileData, validateIdleTimeoutMs } from "./transfer.js";
import type { TransferFailureState } from "./transfer.js";
import { FileTransferStage } from "./types.js";
import type {
  AvatarOwnerClient,
  FileClient,
  FileTransferDefaults,
  FileTransferOptions,
} from "./types.js";
import { isReadableStream } from "./util.js";

const CHANNEL_ZERO = asChannelID(0n);

/** Default in-memory download limit: 256 MiB. */
const DEFAULT_MAX_SIZE = 256 * 1024 * 1024;

/**
 * The server drops a transfer nobody dialled after about 10 seconds (measured
 * on TeamSpeak 3 3.13.8 and TeamSpeak 6 6.0.0: gone from `ftlist` at 10.05 s,
 * voice client hears 2059). Sending `ftstop` for a transfer the server no
 * longer holds crashes TeamSpeak 6, so cleanup `ftstop` is only sent well
 * inside that window.
 */
const STOP_WITHIN_MS = 5_000;

/**
 * How {@link uploadFile} negotiates and moves the file: the options of
 * `initFileUpload` and those of `uploadFileData`. `signal` and `timeoutMs`
 * apply to the negotiation, and `signal` to the transfer too.
 */
export interface UploadFileOptions extends FileUploadOptions, FileTransferOptions {
  /**
   * The host of the file transfer port. Overrides `client.remoteHost` (and any
   * default host bound on a {@link FileTransfer} handle). Required when
   * `client.remoteHost` is `undefined`.
   */
  readonly host?: string | undefined;
  /**
   * The size in bytes of the data to upload, which the server needs before
   * accepting the file. Required for a `ReadableStream<Uint8Array>` or
   * `AsyncIterable<Uint8Array>`; optional for a `Uint8Array` or `Blob` (where a
   * differing value is refused with a `TypeError`). A stream that yields fewer
   * or more bytes than declared fails the upload.
   */
  readonly size?: bigint | number | undefined;
}

/**
 * How {@link downloadFile} negotiates and moves the file. With a
 * `seekPosition` the bytes are the file's from there to its end.
 */
export interface DownloadFileOptions extends FileDownloadOptions, FileTransferOptions {
  /**
   * The host of the file transfer port, overriding `client.remoteHost` (and any
   * default host bound on a {@link FileTransfer} handle). Required when
   * `client.remoteHost` is `undefined`.
   */
  readonly host?: string | undefined;
  /**
   * Write the file into this sink instead of returning its bytes. The sink is
   * neither closed nor aborted, as for `downloadFileData`, so it may take
   * several sequential downloads.
   */
  readonly dest?: ByteSink | undefined;
  /**
   * The most bytes to hold in memory when no `dest` is given; 268435456
   * (256 MiB) by default. A larger download is refused with a
   * {@link FileTransferError} before dialing, and the negotiated transfer is
   * stopped.
   */
  readonly maxSize?: number | undefined;
}

/** Options for classic channel-0 avatar and icon transfers. */
export interface AvatarTransferOptions extends CommandOptions, FileTransferOptions {
  /**
   * The host of the file transfer port, overriding `client.remoteHost` (and any
   * default host bound on a {@link FileTransfer} handle). Required when
   * `client.remoteHost` is `undefined`.
   */
  readonly host?: string | undefined;
  /**
   * The most bytes to hold in memory when downloading an avatar or icon;
   * 268435456 (256 MiB) by default. A larger download is refused with a
   * {@link FileTransferError} before dialing, and the negotiated transfer is
   * stopped.
   */
  readonly maxSize?: number | undefined;
}

function validateMaxSize(maxSize: number | undefined): number {
  const resolved = maxSize ?? DEFAULT_MAX_SIZE;
  if (!Number.isFinite(resolved) || resolved < 0) {
    throw new RangeError(`maxSize is a non-negative number of bytes, not ${String(resolved)}`);
  }
  return resolved;
}

function resolveHost(client: FileClient, host: string | undefined): string {
  const resolved = host ?? client.remoteHost;
  if (resolved === undefined || resolved === "") {
    throw new TypeError(
      "the file transfer port is on a host this connection does not name: pass it as options.host",
    );
  }
  return resolved;
}

function transferPart(options: FileTransferOptions): FileTransferOptions {
  return {
    signal: options.signal,
    dialer: options.dialer,
    trace: options.trace,
    idleTimeoutMs: options.idleTimeoutMs,
  };
}

function sizeOf(data: ByteSource, declared: bigint | number | undefined): bigint {
  let size: bigint | undefined;
  if (declared !== undefined) {
    if (typeof declared === "bigint") {
      if (declared < 0n) {
        throw new RangeError(
          `size is a non-negative whole number of bytes, not ${String(declared)}`,
        );
      }
      size = declared;
    } else {
      if (!Number.isInteger(declared) || declared < 0) {
        throw new RangeError(
          `size is a non-negative whole number of bytes, not ${String(declared)}`,
        );
      }
      size = BigInt(declared);
    }
  }
  if (data instanceof Uint8Array) {
    const actual = BigInt(data.byteLength);
    if (size !== undefined && size !== actual) {
      throw new TypeError(`size says ${size} bytes and the data is ${actual}`);
    }
    return actual;
  }
  if (data instanceof Blob) {
    const actual = BigInt(data.size);
    if (size !== undefined && size !== actual) {
      throw new TypeError(`size says ${size} bytes and the data is ${actual}`);
    }
    return actual;
  }
  if (size === undefined) {
    throw new TypeError("a stream has no known length: pass options.size, in bytes");
  }
  return size;
}

/** Drop the first `skipBytes` bytes from a streaming {@link ByteSource}. */
async function* skipByteSource(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  skipBytes: bigint,
): AsyncGenerator<Uint8Array, void, undefined> {
  let left = skipBytes;
  if (isReadableStream(source)) {
    const reader = source.getReader();
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          return;
        }
        const len = BigInt(value.byteLength);
        if (left >= len) {
          left -= len;
          continue;
        }
        if (left > 0n) {
          yield value.subarray(Number(left));
          left = 0n;
        } else {
          yield value;
        }
      }
    } finally {
      if (!finished) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }
  }

  for await (const chunk of source) {
    const len = BigInt(chunk.byteLength);
    if (left >= len) {
      left -= len;
      continue;
    }
    if (left > 0n) {
      yield chunk.subarray(Number(left));
      left = 0n;
    } else {
      yield chunk;
    }
  }
}

/** Slice or skip `seekPosition` leading bytes of `data` for a resumed upload. */
function sliceFromSeek(data: ByteSource, size: bigint, seekPosition: bigint): ByteSource {
  if (seekPosition <= 0n || seekPosition > size) return data;
  if (data instanceof Uint8Array) return data.subarray(Number(seekPosition));
  if (data instanceof Blob) return data.slice(Number(seekPosition));
  return skipByteSource(data, seekPosition);
}

/**
 * Run the data phase of a negotiated transfer and clean up on pre-connect dial
 * failure within {@link STOP_WITHIN_MS}.
 *
 * Cleanup `ftstop` is sent only when:
 * - the failure occurred structurally during `stage: "dial"` (before `ftkey`
 *   could ever be written),
 * - the caller's `signal` was not aborted, and
 * - fewer than 5 seconds have elapsed since negotiation (guarding against
 *   TeamSpeak 6's crash when stopping an already-expired transfer).
 *
 * The cleanup is best-effort and never replaces the dial error.
 */
async function withDialCleanup(
  client: CommandExecutor,
  serverFileTransferID: ServerFileTransferID,
  signal: AbortSignal | undefined,
  move: (state: TransferFailureState) => Promise<void>,
): Promise<void> {
  const negotiatedAt = performance.now();
  const state: TransferFailureState = { failedStage: undefined };
  try {
    await move(state);
  } catch (error) {
    if (
      state.failedStage === FileTransferStage.Dial &&
      !signal?.aborted &&
      performance.now() - negotiatedAt < STOP_WITHIN_MS
    ) {
      await stopFileTransfer(client, serverFileTransferID).catch(() => {});
    }
    throw error;
  }
}

/**
 * Verify that the server holds the complete file after an upload's connection
 * closed.
 *
 * A client without browse permission receives 2568 (`PermissionsClientInsufficient`)
 * from `ftgetfileinfo` and resolves on the connection close. Missing file
 * (2051/2052) or wrong stored size rejects with a {@link FileTransferError};
 * any other error is rethrown as is.
 */
async function verifyStored(
  client: CommandExecutor,
  channelID: ChannelID,
  path: string,
  size: bigint,
  options: FileOptions,
): Promise<void> {
  let stored: bigint;
  try {
    stored = (
      await getFileInfo(client, channelID, path, {
        password: options.password,
        ...commandOptions(options),
      })
    ).size;
  } catch (error) {
    if (error instanceof ServerError) {
      if (error.code === ErrorCode.PermissionsClientInsufficient) return;
      // 2051 on TeamSpeak 6, 2052 on TeamSpeak 3 for a file that is not there.
      if (error.code === ErrorCode.FileNotFound || error.code === ErrorCode.FileIOError) {
        throw new FileTransferError(`the server closed the upload but has no file ${path}`, {
          cause: error,
        });
      }
    }
    throw error;
  }
  if (stored !== size) {
    throw new FileTransferError(
      `the server closed the upload but holds ${stored} of the ${size} bytes of ${path}`,
    );
  }
}

/** Create an in-memory {@link ByteSink} capped at `maxSize` bytes with zero `Buffer` usage. */
function createMemorySink(maxSize: number): {
  readonly sink: ByteSink;
  readonly toBytes: () => Uint8Array;
} {
  const chunks: Uint8Array[] = [];
  let held = 0;
  const sink: ByteSink = new WritableStream<Uint8Array>({
    write(chunk) {
      held += chunk.byteLength;
      if (held > maxSize) {
        throw new FileTransferError(
          `the download is over the ${maxSize} bytes maxSize allows in memory`,
        );
      }
      chunks.push(chunk);
    },
  });
  const toBytes = (): Uint8Array => {
    if (chunks.length === 0) return new Uint8Array(0);
    if (chunks.length === 1) return new Uint8Array(chunks[0]!);
    const out = new Uint8Array(held);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  };
  return { sink, toBytes };
}

/**
 * Upload a file into a channel's file area: negotiate the transfer
 * (`initFileUpload`), send the bytes (`uploadFileData`), and verify the stored
 * size (`getFileInfo`), in one call.
 *
 * `data` is any {@link ByteSource}: a `Uint8Array`, a Web `Blob`, a Web
 * `ReadableStream<Uint8Array>`, or an `AsyncIterable<Uint8Array>` (including a
 * Node.js `fs.ReadStream`). Pass `options.size` for streaming sources whose
 * length is not known upfront.
 *
 * Dials `options.host ?? client.remoteHost` using `options.dialer` (or the
 * runtime's default dialer). If `client.remoteHost` is `undefined` and no
 * `options.host` is supplied, throws a `TypeError` before negotiating.
 */
export async function uploadFile(
  client: FileClient,
  channelID: ChannelID,
  path: string,
  data: ByteSource,
  options: UploadFileOptions = {},
): Promise<void> {
  const size = sizeOf(data, options.size);
  validateIdleTimeoutMs(options.idleTimeoutMs);
  const host = resolveHost(client, options.host);
  const info = await initFileUpload(client, channelID, path, size, {
    password: options.password,
    overwrite: options.overwrite,
    resume: options.resume,
    ...commandOptions(options),
  });
  const source = sliceFromSeek(data, size, info.seekPosition);
  await withDialCleanup(client, info.serverFileTransferID, options.signal, (state) =>
    runUploadFileData(host, info, source, transferPart(options), state),
  );
  await verifyStored(client, channelID, path, size, options);
}

/**
 * Download a file from a channel's file area into memory or into a streaming
 * {@link ByteSink}: negotiate the transfer (`initFileDownload`) and read the
 * bytes (`downloadFileData`), in one call.
 *
 * With `options.dest`, bytes are written into that sink without closing or
 * aborting it and `maxSize` does not apply. Without `options.dest`, bytes are
 * buffered up to `maxSize` (256 MiB by default); a larger file is rejected
 * with a {@link FileTransferError} before dialing and the negotiated transfer
 * is stopped.
 */
export function downloadFile(
  client: FileClient,
  channelID: ChannelID,
  path: string,
  options: DownloadFileOptions & { readonly dest: ByteSink },
): Promise<void>;
export function downloadFile(
  client: FileClient,
  channelID: ChannelID,
  path: string,
  options?: DownloadFileOptions,
): Promise<Uint8Array>;
export async function downloadFile(
  client: FileClient,
  channelID: ChannelID,
  path: string,
  options: DownloadFileOptions = {},
): Promise<Uint8Array | void> {
  const maxSize = validateMaxSize(options.maxSize);
  validateIdleTimeoutMs(options.idleTimeoutMs);
  const host = resolveHost(client, options.host);
  const info = await initFileDownload(client, channelID, path, {
    password: options.password,
    seekPosition: options.seekPosition,
    ...commandOptions(options),
  });
  if (options.dest !== undefined) {
    const dest = options.dest;
    await withDialCleanup(client, info.serverFileTransferID, options.signal, (state) =>
      runDownloadFileData(host, info, dest, transferPart(options), state),
    );
    return;
  }
  const wanted = info.size - info.seekPosition;
  if (wanted > BigInt(maxSize)) {
    await stopFileTransfer(client, info.serverFileTransferID).catch(() => {});
    throw new FileTransferError(
      `the download is ${wanted} bytes, over the ${maxSize} bytes maxSize allows in memory`,
    );
  }
  const { sink, toBytes } = createMemorySink(maxSize);
  await withDialCleanup(client, info.serverFileTransferID, options.signal, (state) =>
    runDownloadFileData(host, info, sink, transferPart(options), state),
  );
  return toBytes();
}

async function downloadChannelZeroAsset(
  client: FileClient,
  path: string,
  options: AvatarTransferOptions,
): Promise<Uint8Array | undefined> {
  const maxSize = validateMaxSize(options.maxSize);
  validateIdleTimeoutMs(options.idleTimeoutMs);
  const host = resolveHost(client, options.host);
  let info;
  try {
    info = await initFileDownload(client, CHANNEL_ZERO, path, commandOptions(options));
  } catch (error) {
    // TeamSpeak 6 answers 2051 for a missing file, TeamSpeak 3 answers 2054.
    if (
      error instanceof ServerError &&
      (error.code === ErrorCode.FileNotFound || error.code === ErrorCode.FileInvalidPath)
    ) {
      return undefined;
    }
    throw error;
  }
  const wanted = info.size - info.seekPosition;
  if (wanted > BigInt(maxSize)) {
    await stopFileTransfer(client, info.serverFileTransferID).catch(() => {});
    throw new FileTransferError(
      `the download is ${wanted} bytes, over the ${maxSize} bytes maxSize allows in memory`,
    );
  }
  const { sink, toBytes } = createMemorySink(maxSize);
  await withDialCleanup(client, info.serverFileTransferID, options.signal, (state) =>
    runDownloadFileData(host, info, sink, transferPart(options), state),
  );
  return toBytes();
}

/**
 * Upload `data` as this client's avatar and set `client_flag_avatar` to its
 * lower-case hex MD5 digest, so other clients see the change in a
 * `clientUpdated` event.
 *
 * On the wire: `ftinitupload cid=0 name=/avatar_<md5>` with `overwrite=1`,
 * the bytes over the file transfer port, `ftgetfileinfo` against
 * {@link classicAvatarPath}, then `clientupdate client_flag_avatar=<md5>`.
 */
export async function uploadAvatar(
  client: AvatarOwnerClient,
  data: Uint8Array,
  options: AvatarTransferOptions = {},
): Promise<string> {
  validateIdleTimeoutMs(options.idleTimeoutMs);
  const host = resolveHost(client, options.host);
  const hash = md5Hex(data);
  const cmd = commandOptions(options);
  const info = await initFileUpload(
    client,
    CHANNEL_ZERO,
    `/avatar_${hash}`,
    BigInt(data.byteLength),
    {
      overwrite: true,
      ...cmd,
    },
  );
  await withDialCleanup(client, info.serverFileTransferID, options.signal, (state) =>
    runUploadFileData(host, info, data, transferPart(options), state),
  );
  await verifyStored(client, CHANNEL_ZERO, classicAvatarPath(client.uid), BigInt(data.byteLength), {
    ...cmd,
  });
  await updateClient(client, { avatar: hash }, cmd);
  return hash;
}

/**
 * Download the avatar of the client with unique id `uid`, or `undefined` when
 * the server has no avatar file for it (error 2051 on TeamSpeak 6, 2054 on
 * TeamSpeak 3).
 */
export function downloadAvatar(
  client: FileClient,
  uid: UID | string,
  options: AvatarTransferOptions = {},
): Promise<Uint8Array | undefined> {
  return downloadChannelZeroAsset(client, classicAvatarPath(uid), options);
}

/**
 * Upload `data` as a channel-0 icon over classic file transfer and return its
 * {@link IconID} (standard unsigned CRC-32 via `iconIDOf`).
 *
 * On the wire: `ftinitupload cid=0 name=/icon_<id>` with `overwrite=1`, the
 * bytes over the file transfer port, and `ftgetfileinfo` verification.
 */
export async function uploadIcon(
  client: FileClient,
  data: Uint8Array,
  options: AvatarTransferOptions = {},
): Promise<IconID> {
  validateIdleTimeoutMs(options.idleTimeoutMs);
  const host = resolveHost(client, options.host);
  const id = iconIDOf(data);
  const path = classicIconPath(id);
  const cmd = commandOptions(options);
  const info = await initFileUpload(client, CHANNEL_ZERO, path, BigInt(data.byteLength), {
    overwrite: true,
    ...cmd,
  });
  await withDialCleanup(client, info.serverFileTransferID, options.signal, (state) =>
    runUploadFileData(host, info, data, transferPart(options), state),
  );
  await verifyStored(client, CHANNEL_ZERO, path, BigInt(data.byteLength), { ...cmd });
  return id;
}

/**
 * Download a channel-0 icon by its {@link IconID}, or `undefined` when the
 * server has no file for it (error 2051 on TeamSpeak 6, 2054 on TeamSpeak 3).
 */
export function downloadIcon(
  client: FileClient,
  id: IconID,
  options: AvatarTransferOptions = {},
): Promise<Uint8Array | undefined> {
  return downloadChannelZeroAsset(client, classicIconPath(id), options);
}

/**
 * Bound session handle for classic TeamSpeak file transfers.
 *
 * Binds a {@link FileClient} and default transfer options (`dialer`, `host`,
 * `idleTimeoutMs`, `maxSize`, `trace`) once at the composition root so every
 * transfer invoked through the handle inherits them automatically unless
 * overridden per call.
 */
export class FileTransfer<C extends FileClient = FileClient> {
  readonly #client: C;
  readonly #defaults: FileTransferDefaults;

  /**
   * Create a classic file transfer handle bound to `client` and optional
   * `defaults`. The `defaults` object (and its `trace`) is shallow-copied so
   * later mutations by the caller have no effect.
   */
  constructor(client: C, defaults: FileTransferDefaults = {}) {
    if (defaults.idleTimeoutMs !== undefined) {
      validateIdleTimeoutMs(defaults.idleTimeoutMs);
    }
    if (defaults.maxSize !== undefined) {
      validateMaxSize(defaults.maxSize);
    }
    this.#client = client;
    this.#defaults = {
      dialer: defaults.dialer,
      host: defaults.host,
      idleTimeoutMs: defaults.idleTimeoutMs,
      maxSize: defaults.maxSize,
      trace: defaults.trace === undefined ? undefined : { ...defaults.trace },
    };
  }

  #mergeUpload(options?: UploadFileOptions): UploadFileOptions {
    return {
      ...options,
      dialer: options?.dialer ?? this.#defaults.dialer,
      host: options?.host ?? this.#defaults.host,
      idleTimeoutMs: options?.idleTimeoutMs ?? this.#defaults.idleTimeoutMs,
      trace: options?.trace ?? this.#defaults.trace,
    };
  }

  #mergeDownload(options?: DownloadFileOptions): DownloadFileOptions {
    return {
      ...options,
      dialer: options?.dialer ?? this.#defaults.dialer,
      host: options?.host ?? this.#defaults.host,
      idleTimeoutMs: options?.idleTimeoutMs ?? this.#defaults.idleTimeoutMs,
      maxSize: options?.maxSize ?? this.#defaults.maxSize,
      trace: options?.trace ?? this.#defaults.trace,
    };
  }

  #mergeAvatar(options?: AvatarTransferOptions): AvatarTransferOptions {
    return {
      ...options,
      dialer: options?.dialer ?? this.#defaults.dialer,
      host: options?.host ?? this.#defaults.host,
      idleTimeoutMs: options?.idleTimeoutMs ?? this.#defaults.idleTimeoutMs,
      maxSize: options?.maxSize ?? this.#defaults.maxSize,
      trace: options?.trace ?? this.#defaults.trace,
    };
  }

  /** Upload a file into channel `cid` at `path`. See {@link uploadFile}. */
  upload(
    cid: ChannelID,
    path: string,
    data: ByteSource,
    options?: UploadFileOptions,
  ): Promise<void> {
    return uploadFile(this.#client, cid, path, data, this.#mergeUpload(options));
  }

  /** Download a file from channel `cid` at `path` into `options.dest`. See {@link downloadFile}. */
  download(
    cid: ChannelID,
    path: string,
    options: DownloadFileOptions & { readonly dest: ByteSink },
  ): Promise<void>;
  /** Download a file from channel `cid` at `path` into memory. See {@link downloadFile}. */
  download(cid: ChannelID, path: string, options?: DownloadFileOptions): Promise<Uint8Array>;
  download(
    cid: ChannelID,
    path: string,
    options?: DownloadFileOptions,
  ): Promise<Uint8Array | void> {
    const merged = this.#mergeDownload(options);
    if (merged.dest !== undefined) {
      return downloadFile(this.#client, cid, path, { ...merged, dest: merged.dest });
    }
    return downloadFile(this.#client, cid, path, merged);
  }

  /** Upload `data` as a channel-0 icon and return its {@link IconID}. See {@link uploadIcon}. */
  uploadIcon(data: Uint8Array, options?: AvatarTransferOptions): Promise<IconID> {
    return uploadIcon(this.#client, data, this.#mergeAvatar(options));
  }

  /** Download a channel-0 icon by its {@link IconID}, or `undefined` if absent. See {@link downloadIcon}. */
  downloadIcon(id: IconID, options?: AvatarTransferOptions): Promise<Uint8Array | undefined> {
    return downloadIcon(this.#client, id, this.#mergeAvatar(options));
  }

  /** Download a client's avatar by `uid`, or `undefined` if absent. See {@link downloadAvatar}. */
  downloadAvatar(
    uid: UID | string,
    options?: AvatarTransferOptions,
  ): Promise<Uint8Array | undefined> {
    return downloadAvatar(this.#client, uid, this.#mergeAvatar(options));
  }

  /**
   * Upload `data` as this client's avatar and update `client_flag_avatar`.
   * Available only when bound to an {@link AvatarOwnerClient}. See {@link uploadAvatar}.
   */
  uploadAvatar(
    this: FileTransfer<AvatarOwnerClient>,
    data: Uint8Array,
    options?: AvatarTransferOptions,
  ): Promise<string> {
    return uploadAvatar(this.#client, data, this.#mergeAvatar(options));
  }

  /** List entries in one directory of channel `cid`. See {@link listFiles}. */
  list(cid: ChannelID, path: string, options?: FileOptions): Promise<FileEntry[]> {
    return listFiles(this.#client, cid, path, options);
  }

  /** Recursively list files and directories under `path` in channel `cid`. See {@link listFilesRecursive}. */
  listRecursive(cid: ChannelID, path: string, options?: FileTreeOptions): Promise<FileTreeEntry[]> {
    return listFilesRecursive(this.#client, cid, path, options);
  }

  /** Inspect size and timestamp of one file in channel `cid`. See {@link getFileInfo}. */
  getInfo(cid: ChannelID, path: string, options?: FileOptions): Promise<FileEntry> {
    return getFileInfo(this.#client, cid, path, options);
  }

  /** Create a directory in channel `cid`. See {@link createDirectory}. */
  createDirectory(cid: ChannelID, dirname: string, options?: FileOptions): Promise<void> {
    return createDirectory(this.#client, cid, dirname, options);
  }

  /** Delete one or more files in channel `cid`. See {@link deleteFile}. */
  delete(cid: ChannelID, paths: string | readonly string[], options?: FileOptions): Promise<void> {
    return deleteFile(this.#client, cid, paths, options);
  }

  /** Rename or move a file in channel `cid`. See {@link renameFile}. */
  rename(
    cid: ChannelID,
    oldName: string,
    newName: string,
    options?: FileRenameOptions,
  ): Promise<void> {
    return renameFile(this.#client, cid, oldName, newName, options);
  }

  /** List active transfers on the server. See {@link listActiveTransfers}. */
  listActive(options?: CommandOptions): Promise<ActiveTransfer[]> {
    return listActiveTransfers(this.#client, options);
  }

  /** Cancel a running transfer by its server transfer id. See {@link stopFileTransfer}. */
  stop(
    serverFileTransferID: ServerFileTransferID,
    options?: FileTransferStopOptions,
  ): Promise<void> {
    return stopFileTransfer(this.#client, serverFileTransferID, options);
  }

  /** Remove this client's own avatar in channel 0. See {@link removeAvatar}. */
  removeAvatar(options?: CommandOptions): Promise<boolean> {
    return removeAvatar(this.#client, options);
  }

  /** Delete a channel-0 icon file by its {@link IconID}. See {@link removeIcon}. */
  removeIcon(id: IconID, options?: CommandOptions): Promise<void> {
    return removeIcon(this.#client, id, options);
  }
}
