/**
 * TeamSpeak 6 S3 file transfer.
 *
 * A TeamSpeak 6 server started with S3 file transfer keeps channel files in an
 * S3-compatible bucket, and says so: its `extensions`
 * (`client.serverCapabilities.extensions`) name `"s3"`. A client asks the
 * server for a presigned URL over the voice connection and moves the bytes
 * with a plain HTTPS request to the storage; nothing goes through the server's
 * file transfer port.
 *
 * TeamSpeak does not document these commands. Everything here was measured on
 * TeamSpeak 6 (6.0.0-beta13.1 through 6.0.0-beta15) with an S3-compatible
 * storage behind TLS:
 *
 * - They run on the voice connection, which is why they take an
 *   {@link S3CapableClient}: WebQuery refuses them as unknown commands.
 * - The server keeps each channel's file list in memory, takes a file out of it
 *   when it deletes one, and reads it from the storage again when told an
 *   upload is done: a file stored without {@link completeS3FileUpload} is not
 *   listed.
 * - Other clients are told nothing when a file is uploaded or deleted.
 * - The classic file commands (`ftinitupload`, `ftgetfilelist`, …) still work
 *   on such a server, and reach a separate store: a file uploaded one way is
 *   not listed the other.
 * - A rename is a server-side copy in the storage followed by a delete (signed
 *   properly from 6.0.0-beta15 on; see {@link renameS3File}).
 *
 * Every function takes the channel password as `password`, in cleartext, and
 * sends it the way every file command does.
 */

import { NoDataError, ServerExtension } from "@honeybbq/teamspeak";
import type {
  ByteSink,
  ByteSource,
  ChannelID,
  CommandOptions,
  CommandRequest,
} from "@honeybbq/teamspeak";
import { S3TransferError, S3UnsupportedError } from "./errors.js";
import { parseFileList } from "./list.js";
import { S3CommandName, s3Request } from "./protocol.js";
import type {
  CompleteS3UploadOptions,
  DownloadS3FileOptions,
  S3CapableClient,
  S3DownloadDataOptions,
  S3FileDownloadInfo,
  S3FileEntry,
  S3FileOptions,
  S3FileRename,
  S3FileUploadInfo,
  S3TransferOptions,
  S3UploadResult,
  UploadS3FileOptions,
} from "./types.js";

const UTF8_DECODER = new TextDecoder();

/** Default memory cap for in-memory downloads when no `dest` is given (256 MiB). */
const DEFAULT_MAX_SIZE = 256 * 1024 * 1024;

/** How much of a storage's error answer is read for its `<Code>`. */
const ERROR_BODY_LIMIT = 64 * 1024;

/** Refuse before sending unless the server names the S3 extension. */
function assertS3(client: S3CapableClient): void {
  const { family, version, extensions } = client.serverCapabilities;
  if (!extensions.includes(ServerExtension.S3)) {
    throw new S3UnsupportedError(family, version, extensions);
  }
}

/** Validate `maxSize` as a finite non-negative number of bytes. */
export function assertMaxSize(maxSize: number): void {
  if (!Number.isFinite(maxSize) || maxSize < 0) {
    throw new RangeError(`maxSize is a non-negative number of bytes, not ${String(maxSize)}`);
  }
}

/**
 * The path as the server takes it: from the channel's root, with a leading
 * slash added when missing.
 *
 * The server signs the URL for the path exactly as it is given, so only a
 * plain path to a file is taken: a URL parser resolves a `.` or `..` segment
 * away, and the request would not be the one signed; an empty segment
 * (`a//b`, or a slash at the end) names no directory or no file, and a storage
 * may refuse it outright; and no file name has a control character in it.
 */
function s3Path(path: string): string {
  const full = path.startsWith("/") ? path : `/${path}`;
  for (let i = 0; i < full.length; i++) {
    const code = full.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new TypeError(`the S3 file path ${JSON.stringify(path)} has a control character`);
    }
  }
  for (const segment of full.slice(1).split("/")) {
    if (segment === "") {
      throw new TypeError(
        `the S3 file path ${JSON.stringify(path)} has an empty segment, or names no file`,
      );
    }
    if (segment === "." || segment === "..") {
      throw new TypeError(
        `the S3 file path ${JSON.stringify(path)} has a ${JSON.stringify(segment)} segment`,
      );
    }
  }
  return full;
}

/** The part of the options a command reads. */
function commandOptions(options: CommandOptions): CommandOptions {
  return {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    ...(options.onSent === undefined ? {} : { onSent: options.onSent }),
  };
}

/** Ask for one presigned URL. */
async function presign(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  verb: "PUT" | "GET",
  length: bigint,
  options: S3FileOptions,
): Promise<{ path: string; url: string }> {
  assertS3(client);
  const key = s3Path(path);
  // The channel goes on the first row and each file on a row of its own: the
  // server answers a file named on the first row with no URL.
  const rows = await client.send(
    s3Request(S3CommandName.GetPresignedURL, {
      params: [
        ["chid", channelID],
        ["chpw", options.password ?? ""],
      ],
      rows: [
        [],
        [
          ["key", key],
          ["verb", verb],
          ["length", length],
        ],
      ],
      passwords: ["chpw"],
    }),
    commandOptions(options),
  );
  const row = rows.find((r) => typeof r["url"] === "string" && r["url"] !== "");
  if (row === undefined) throw new NoDataError(S3CommandName.GetPresignedURL);
  return { path: row["key"] || key, url: row["url"]! };
}

/**
 * Ask the server to sign an upload of `size` bytes to `path` in a channel's S3
 * file area. Pass the result to {@link uploadS3FileData} to send the file, then
 * to {@link completeS3FileUpload}; {@link uploadS3File} does all three.
 *
 * The upload replaces a file already at the path: the storage keeps no other
 * copy, and nothing asks first. A client without upload power is refused with
 * 2049 (invalid file permissions); from TeamSpeak 6 6.0.0-beta15 on, replacing
 * an existing file also requires delete power (`i_ft_file_delete_power`,
 * refused with 2049 without it). A path into a directory the channel's file
 * list does not have yet needs directory create power as well, and is refused
 * with 2049 without it; an area with no files at all takes any path. The
 * directory is no object of its own: it is there while a file is in it.
 * Characters the server disallows in S3 object keys (from 6.0.0-beta15 on,
 * `?`, `*`, `:`, `\`, `<`, `>`, `"` and `|`) are refused with 2054 (invalid
 * file path).
 *
 * Rejects with an {@link S3UnsupportedError} unless the server names `"s3"`
 * among its extensions, and with a `TypeError` for a path that cannot be sent
 * (see {@link uploadS3File}).
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function initS3FileUpload(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  size: bigint,
  options: S3FileOptions = {},
): Promise<S3FileUploadInfo> {
  if (size < 0n) throw new RangeError(`size is a non-negative number of bytes, not ${size}`);
  const signed = await presign(client, channelID, path, "PUT", size, options);
  return { channelID, path: signed.path, size, url: signed.url };
}

/**
 * Ask the server to sign a download of `path` from a channel's S3 file area.
 * Pass the result to {@link downloadS3FileData}; {@link downloadS3File} does
 * both.
 *
 * The server signs a download whether or not the file is there: a missing one
 * is the 404 of the download itself. A client without download power is
 * refused with 2049 (invalid file permissions), as is a channel that does not
 * exist.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function initS3FileDownload(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  options: S3FileOptions = {},
): Promise<S3FileDownloadInfo> {
  const signed = await presign(client, channelID, path, "GET", 0n, options);
  return { channelID, path: signed.path, url: signed.url };
}

/** The `success` of an answer that reports one, or a NoDataError for an answer without it. */
function succeeded(rows: ReadonlyArray<Record<string, string>>, command: string): boolean {
  const row = rows.find((r) => r["success"] !== undefined);
  if (row === undefined) throw new NoDataError(command);
  return row["success"] === "1";
}

/**
 * Tell the server an upload is stored, after {@link uploadS3FileData}. The
 * server then reads the channel's file list from the storage again, and lists
 * the file; without this it does not.
 *
 * Rejects with an {@link S3TransferError} when the server reports that its own
 * request to the storage failed.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function completeS3FileUpload(
  client: S3CapableClient,
  info: S3FileUploadInfo,
  options: CompleteS3UploadOptions = {},
): Promise<void> {
  assertS3(client);
  // `options.etag` is accepted for forward compatibility: the server reads the
  // channel and nothing else (measured on TeamSpeak 6 6.0.0-beta13.1, it lists
  // the channel again whatever else the command says).
  const rows = await client.send(
    s3Request(S3CommandName.UploadDoneNotification, {
      params: [
        ["chid", info.channelID],
        ["chpw", options.password ?? ""],
      ],
      passwords: ["chpw"],
    }),
    commandOptions(options),
  );
  if (!succeeded(rows, S3CommandName.UploadDoneNotification)) {
    throw new S3TransferError(
      `the server could not read the file list of channel ${info.channelID} from its storage`,
    );
  }
}

/**
 * Every file in a channel's S3 file area, in the storage's order (by path), as
 * the server last read them from the storage.
 *
 * The list is the whole area, files in directories included: there are no
 * directories, only paths. A file uploaded without
 * {@link completeS3FileUpload} is missing from it until the server reads the
 * list again. From TeamSpeak 6 6.0.0-beta15 on, listing checks browse power
 * (`i_ft_file_browse_power`) and refuses a missing channel with 2568
 * (insufficient client permissions); earlier betas returned an empty list.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function listS3Files(
  client: S3CapableClient,
  channelID: ChannelID,
  options: S3FileOptions = {},
): Promise<S3FileEntry[]> {
  assertS3(client);
  const rows = await client.send(
    s3Request(S3CommandName.ListFiles, {
      params: [
        ["chid", channelID],
        ["chpw", options.password ?? ""],
      ],
      passwords: ["chpw"],
    }),
    commandOptions(options),
  );
  const row = rows.find((r) => r["b64_json"] !== undefined);
  if (row === undefined) throw new NoDataError(S3CommandName.ListFiles);
  return parseFileList(row["b64_json"]!);
}

/**
 * Delete files from a channel's S3 file area: one path, or several in one
 * command (`s3ft_deletefiles`, each file on a row of its own). The server
 * deletes them from the storage and from the file list it keeps; an empty list
 * sends nothing.
 *
 * Deleting a file that is not there succeeds, as the storage's delete does. A
 * client without delete power is refused with 2568 (insufficient client
 * permissions), and then nothing is deleted. Rejects with an
 * {@link S3TransferError} when the server reports that its own request to the
 * storage failed.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function deleteS3File(
  client: S3CapableClient,
  channelID: ChannelID,
  paths: string | readonly string[],
  options: S3FileOptions = {},
): Promise<void> {
  assertS3(client);
  const keys = (typeof paths === "string" ? [paths] : paths).map(s3Path);
  if (keys.length === 0) return;
  // The single command deletes the file of its first row and passes over any
  // further row; the batch keeps the first row for the channel and password and
  // puts each file on its own following row, which works on both 6.0.0-beta15+
  // and earlier betas (where row 0 was skipped).
  const command: CommandRequest =
    keys.length === 1
      ? s3Request(S3CommandName.DeleteFile, {
          params: [
            ["chid", channelID],
            ["chpw", options.password ?? ""],
            ["key", keys[0]!],
          ],
          passwords: ["chpw"],
        })
      : s3Request(S3CommandName.DeleteFiles, {
          params: [
            ["chid", channelID],
            ["chpw", options.password ?? ""],
          ],
          rows: [
            [],
            ...keys.map(
              (key) =>
                [
                  ["chid", channelID],
                  ["key", key],
                ] as const,
            ),
          ],
          passwords: ["chpw"],
        });
  const rows = await client.send(command, commandOptions(options));
  if (!succeeded(rows, command.command)) {
    throw new S3TransferError(
      keys.length === 1
        ? `the server could not delete ${keys[0]!} from its storage`
        : `the server could not delete the ${keys.length} files from its storage`,
    );
  }
}

/**
 * Rename or move one file within a channel's S3 file area (`s3ft_renamefile`).
 * The server copies the file in the storage to the new path, deletes the old
 * one, and updates the file list it keeps. A file already at the new path is
 * replaced. There is no move to another channel.
 *
 * A client without rename power is refused with 2568 (insufficient client
 * permissions); from TeamSpeak 6 6.0.0-beta15 on, replacing an existing file
 * at `newPath` also requires delete power (2568 without it), and renaming a
 * path onto itself or using server-disallowed path characters is refused with
 * 2054 (invalid file path). Rejects with an {@link S3TransferError} when the
 * server reports that it did not rename the file (for example, there is none
 * at the old path or the storage refused the server's copy).
 *
 * TeamSpeak 6 6.0.0-beta15 signs the server's `CopyObject` request properly,
 * so renames succeed on signature-verifying storages such as RustFS. Earlier
 * betas (6.0.0-beta13.1 and 6.0.0-beta14) left `x-amz-copy-source` unsigned,
 * causing signature-checking storages to refuse the copy and leave the file.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function renameS3File(
  client: S3CapableClient,
  channelID: ChannelID,
  oldPath: string,
  newPath: string,
  options: S3FileOptions = {},
): Promise<void> {
  assertS3(client);
  const from = s3Path(oldPath);
  const to = s3Path(newPath);
  const rows = await client.send(
    s3Request(S3CommandName.RenameFile, {
      params: [
        ["chid", channelID],
        ["chpw", options.password ?? ""],
        ["key_old", from],
        ["key_new", to],
      ],
      passwords: ["chpw"],
    }),
    commandOptions(options),
  );
  if (!succeeded(rows, S3CommandName.RenameFile)) {
    throw new S3TransferError(`the server did not rename ${from} to ${to}`);
  }
}

/**
 * Rename several files within a channel's S3 file area in one command
 * (`s3ft_renamefiles`, each file on a row of its own). Each is renamed as by
 * {@link renameS3File}; an empty list sends nothing.
 *
 * The server tries every rename, and answers once: whether the batch's last
 * rename was done, and nothing about the others. So this rejects with an
 * {@link S3TransferError} when the last one failed, whatever became of the
 * rest, and resolves when it succeeded even if an earlier one failed. List the
 * files, or rename them one at a time, to know each outcome. After a batch
 * whose last rename failed, the list the server keeps shows the others a
 * moment later rather than at once.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function renameS3Files(
  client: S3CapableClient,
  channelID: ChannelID,
  renames: readonly S3FileRename[],
  options: S3FileOptions = {},
): Promise<void> {
  assertS3(client);
  const pairs = renames.map(({ oldPath, newPath }) => [s3Path(oldPath), s3Path(newPath)] as const);
  if (pairs.length === 0) return;
  const rows = await client.send(
    s3Request(S3CommandName.RenameFiles, {
      params: [
        ["chid", channelID],
        ["chpw", options.password ?? ""],
      ],
      rows: [
        [],
        ...pairs.map(
          ([from, to]) =>
            [
              ["chid", channelID],
              ["key_old", from],
              ["key_new", to],
            ] as const,
        ),
      ],
      passwords: ["chpw"],
    }),
    commandOptions(options),
  );
  if (!succeeded(rows, S3CommandName.RenameFiles)) {
    const [from, to] = pairs[pairs.length - 1]!;
    throw new S3TransferError(
      `the server reports that the last rename of the batch, ${from} to ${to}, was not done`,
    );
  }
}

/**
 * Validate a presigned URL before calling `fetch`.
 *
 * Only `https:` is allowed by default; `http:` is allowed only when
 * `options.allowInsecureHttp === true`. Any other scheme (`file:`, `data:`,
 * invalid URL) is always refused. The presigned URL itself is never placed in
 * the error message.
 */
function validatePresignedUrl(what: string, url: string, options: S3TransferOptions): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new S3TransferError(`${what} received an invalid presigned URL`);
  }
  if (parsed.protocol === "https:") return;
  if (parsed.protocol === "http:") {
    if (options.allowInsecureHttp === true) return;
    throw new S3TransferError(
      `${what} refused an insecure http: presigned URL (pass allowInsecureHttp: true to allow)`,
    );
  }
  throw new S3TransferError(
    `${what} refused a presigned URL with unsupported scheme ${JSON.stringify(parsed.protocol)}`,
  );
}

/** Concatenate byte chunks into a single `Uint8Array` with zero `Buffer` usage. */
function concatChunks(chunks: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * The storage's answer to a request that failed, as an S3TransferError. The
 * body is read only for its `<Code>`, and only so far.
 */
async function storageRefused(what: string, response: Response): Promise<S3TransferError> {
  let code: string | undefined;
  try {
    const body = await readAtMost(response, ERROR_BODY_LIMIT);
    code = /<Code>([^<]{1,128})<\/Code>/.exec(body)?.[1];
  } catch {
    // No body to read: the status says enough.
  }
  return new S3TransferError(
    `the storage refused ${what}: HTTP ${response.status}${code === undefined ? "" : ` ${code}`}`,
    { status: response.status, code },
  );
}

/** Up to `limit` bytes of a response's body, as text; the rest is not read. */
async function readAtMost(response: Response, limit: number): Promise<string> {
  const body = response.body;
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (length < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = limit - length;
      const slice = value.byteLength > room ? value.subarray(0, room) : value;
      chunks.push(slice);
      length += slice.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return UTF8_DECODER.decode(concatChunks(chunks, length));
}

/** Find an S3TransferError on `error` or its `.cause` chain, if any. */
function findS3TransferError(error: unknown): S3TransferError | undefined {
  let cur: unknown = error;
  for (let depth = 0; depth < 6 && cur !== undefined && cur !== null; depth++) {
    if (cur instanceof S3TransferError) return cur;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Send one request to the storage. Validates the URL scheme before calling
 * `fetch`, omits ambient credentials, refuses redirects (both via
 * `redirect: "error"` and an explicit `3xx` / `opaqueredirect` check for
 * custom `fetch` implementations), and never puts the URL in an error message.
 */
async function request(
  what: string,
  url: string,
  init: RequestInit,
  options: S3TransferOptions,
): Promise<Response> {
  validatePresignedUrl(what, url, options);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      credentials: "omit",
      redirect: "error",
      signal: options.signal ?? null,
    });
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    const transferError = findS3TransferError(error);
    if (transferError !== undefined) throw transferError;
    throw new S3TransferError(`${what} got no answer from the storage`, { cause: error });
  }
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {});
    const status = response.status >= 300 && response.status < 400 ? response.status : undefined;
    throw new S3TransferError(
      `${what} refused a redirect from the storage${status === undefined ? "" : `: HTTP ${status}`}`,
      { status },
    );
  }
  return response;
}

/**
 * Wrap a streaming `ByteSource` in a Web `ReadableStream<Uint8Array>` that
 * passes exactly `expected` bytes and fails with an {@link S3TransferError}
 * if the source yields fewer bytes, more bytes, or errors.
 */
function exactSizeStream(
  what: string,
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  expected: bigint,
  onError: (error: S3TransferError) => void,
): ReadableStream<Uint8Array> {
  let sent = 0n;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let iterator: AsyncIterator<Uint8Array> | undefined;

  const cleanup = async (reason?: unknown): Promise<void> => {
    const r = reader;
    reader = undefined;
    if (r !== undefined) {
      await r.cancel(reason).catch(() => {});
      try {
        r.releaseLock();
      } catch {
        // Already released.
      }
    }
    const it = iterator;
    iterator = undefined;
    if (it !== undefined) {
      await it.return?.().catch(() => {});
    }
  };

  const fail = async (
    controller: ReadableStreamDefaultController<Uint8Array>,
    error: S3TransferError,
  ): Promise<void> => {
    onError(error);
    await cleanup(error);
    controller.error(error);
  };

  const nextChunk = async (): Promise<
    { readonly done: true } | { readonly done: false; readonly value: Uint8Array }
  > => {
    if (source instanceof ReadableStream) {
      reader ??= source.getReader();
      const result = await reader.read();
      return result.done ? { done: true } : { done: false, value: result.value };
    }
    iterator ??= source[Symbol.asyncIterator]();
    const result = await iterator.next();
    return result.done ? { done: true } : { done: false, value: result.value };
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (true) {
          const step = await nextChunk();
          if (step.done) {
            if (sent !== expected) {
              await fail(
                controller,
                new S3TransferError(
                  `S3 upload ended after ${sent} of the declared ${expected} bytes`,
                ),
              );
              return;
            }
            if (reader !== undefined) {
              const r = reader;
              reader = undefined;
              try {
                r.releaseLock();
              } catch {
                // Already released.
              }
            }
            iterator = undefined;
            controller.close();
            return;
          }
          const chunk = step.value;
          if (!(chunk instanceof Uint8Array)) {
            await fail(
              controller,
              new S3TransferError(`${what} source stream yielded a non-Uint8Array chunk`),
            );
            return;
          }
          if (chunk.byteLength === 0) continue;
          const chunkLen = BigInt(chunk.byteLength);
          if (sent + chunkLen > expected) {
            await fail(
              controller,
              new S3TransferError(`S3 upload sent more than the declared ${expected} bytes`),
            );
            return;
          }
          sent += chunkLen;
          controller.enqueue(chunk);
          return;
        }
      } catch (error) {
        const wrapped =
          error instanceof S3TransferError
            ? error
            : new S3TransferError(`${what} source stream failed`, { cause: error });
        await fail(controller, wrapped);
      }
    },
    async cancel(reason) {
      await cleanup(reason);
    },
  });
}

/**
 * Send a file to the storage, over an upload {@link initS3FileUpload} signed.
 * `data` must be exactly `info.size` bytes: a `Uint8Array` or `Blob` of
 * another size is refused with `TypeError` before anything is sent, and a
 * `ReadableStream` or `AsyncIterable` that gives fewer or more bytes (or
 * errors) fails with an {@link S3TransferError}.
 *
 * Resolves with the storage's {@link S3UploadResult} (including `etag` when
 * sent) once the storage has answered that it stored the file. Then call
 * {@link completeS3FileUpload}, or the server does not list it. A failure is an
 * {@link S3TransferError}: 403 for a URL that expired.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function uploadS3FileData(
  info: S3FileUploadInfo,
  data: ByteSource,
  options: S3TransferOptions = {},
): Promise<S3UploadResult> {
  if (info.size < 0n) {
    throw new RangeError(`size is a non-negative number of bytes, not ${info.size}`);
  }
  const what = `the upload of ${info.path}`;
  // Signed with the URL: the storage refuses a body of another length.
  const init: RequestInit = { method: "PUT", headers: { "content-length": String(info.size) } };
  let bodyError: S3TransferError | undefined;
  if (data instanceof Uint8Array || data instanceof Blob) {
    const length = data instanceof Uint8Array ? data.byteLength : data.size;
    if (BigInt(length) !== info.size) {
      throw new TypeError(`the upload is signed for ${info.size} bytes and the data is ${length}`);
    }
    validatePresignedUrl(what, info.url, options);
    init.body = data;
  } else {
    validatePresignedUrl(what, info.url, options);
    init.body = exactSizeStream(what, data, info.size, (error) => {
      bodyError ??= error;
    });
    init.duplex = "half";
  }
  let response: Response;
  try {
    response = await request(what, info.url, init, options);
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (bodyError !== undefined) throw bodyError;
    throw error;
  }
  if (bodyError !== undefined) {
    await response.body?.cancel().catch(() => {});
    throw bodyError;
  }
  if (!response.ok) throw await storageRefused(what, response);
  const etag = response.headers.get("etag") ?? undefined;
  await response.body?.cancel().catch(() => {});
  return { etag };
}

/**
 * Read a file from the storage into `dest`, over a download
 * {@link initS3FileDownload} signed. Resolves once the file is written; `dest`
 * is unlocked via `releaseLock()` and not closed, so it may take another
 * download.
 *
 * A file that is not there is an {@link S3TransferError} with status 404; a URL
 * that expired, one with 403.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function downloadS3FileData(
  info: S3FileDownloadInfo,
  dest: ByteSink,
  options: S3DownloadDataOptions = {},
): Promise<void> {
  const response = await openDownload(info, options);
  await writeBody(
    `the download of ${info.path}`,
    response,
    dest,
    skipFor(response, options),
    options,
  );
}

/** The bytes to drop from the start of a download: those a storage that ignored the range sent. */
function skipFor(response: Response, options: S3DownloadDataOptions): bigint {
  const seek = options.seekPosition ?? 0n;
  return seek > 0n && response.status === 200 ? seek : 0n;
}

/** Ask the storage for the file, from `seekPosition` on, and check that it answered with it. */
async function openDownload(
  info: S3FileDownloadInfo,
  options: S3DownloadDataOptions,
): Promise<Response> {
  const seek = options.seekPosition ?? 0n;
  if (seek < 0n) throw new RangeError(`seekPosition is a non-negative offset, not ${seek}`);
  const what = `the download of ${info.path}`;
  const response = await request(
    what,
    info.url,
    seek > 0n ? { headers: { range: `bytes=${seek}-` } } : {},
    options,
  );
  // 206 is the part asked for; a storage that ignores the range sends the
  // whole file with 200, and the bytes before the offset are dropped.
  if (response.status !== 200 && !(seek > 0n && response.status === 206)) {
    throw await storageRefused(what, response);
  }
  return response;
}

/**
 * Write a response's body into `dest`, less its first `skip` bytes.
 * Releases the lock on `dest` without closing it so `dest` stays open for
 * sequential downloads.
 */
async function writeBody(
  what: string,
  response: Response,
  dest: ByteSink,
  skip: bigint,
  options: S3TransferOptions,
): Promise<void> {
  const body = response.body;
  if (body === null) return;
  const signal = options.signal;
  if (signal?.aborted) {
    await body.cancel(signal.reason).catch(() => {});
    throw signal.reason;
  }
  const reader = body.getReader();
  const writer = dest.getWriter();
  const onAbort = (): void => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  let left = skip;
  try {
    while (true) {
      let readResult: Awaited<ReturnType<typeof reader.read>>;
      try {
        readResult = await reader.read();
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (error instanceof S3TransferError) throw error;
        throw new S3TransferError(`${what} broke off`, { cause: error });
      }
      if (signal?.aborted) throw signal.reason;
      if (readResult.done) break;
      let chunk = readResult.value;
      if (left > 0n) {
        const chunkLen = BigInt(chunk.byteLength);
        if (left >= chunkLen) {
          left -= chunkLen;
          continue;
        }
        chunk = chunk.subarray(Number(left));
        left = 0n;
      }
      if (chunk.byteLength === 0) continue;
      // The caller's sink failing is its own error, not the storage's.
      try {
        await writer.ready;
        await writer.write(chunk);
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        throw error;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    writer.releaseLock();
  }
}

/**
 * Upload a file into a channel's S3 file area: sign the upload
 * ({@link initS3FileUpload}), send the file to the storage
 * ({@link uploadS3FileData}) and tell the server it is stored
 * ({@link completeS3FileUpload}), in one call.
 *
 * `data` is a `Uint8Array`, a `Blob`, a `ReadableStream<Uint8Array>`, or any
 * `AsyncIterable<Uint8Array>` (with `options.size` the number of bytes a
 * streaming source will give). Resolves once the storage has stored the file
 * and the server lists it. The file replaces one already at the path.
 *
 * `path` runs from the channel's root; a leading slash is added when missing,
 * and the directories in it need not exist. A path is refused with a
 * `TypeError` when an HTTP client would not send the URL the server signs for
 * it: one with an empty, `.` or `..` segment, a control character, or a slash
 * at its end.
 *
 * A refusal by the server is the `ServerError` it sends (2049 for a client
 * without upload, delete-on-replace, or directory-create power; 2054 for a
 * server-disallowed path); a failure of the storage request, a stream length
 * mismatch, or a server that reports its own request to the storage failed is
 * an {@link S3TransferError}. A server that does not name `"s3"` among its
 * extensions is refused with an {@link S3UnsupportedError} before anything is
 * sent.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function uploadS3File(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  data: ByteSource,
  options: UploadS3FileOptions = {},
): Promise<void> {
  const size = sizeOf(data, options.size);
  const info = await initS3FileUpload(client, channelID, path, size, options);
  const result = await uploadS3FileData(info, data, options);
  await completeS3FileUpload(client, info, { ...options, etag: result.etag });
}

function sizeOf(data: ByteSource, declared: bigint | number | undefined): bigint {
  if (
    declared !== undefined &&
    (typeof declared === "number" ? !Number.isSafeInteger(declared) || declared < 0 : declared < 0n)
  ) {
    throw new RangeError(`size is a non-negative whole number of bytes, not ${String(declared)}`);
  }
  const size = declared === undefined ? undefined : BigInt(declared);
  if (data instanceof Uint8Array || data instanceof Blob) {
    const length = BigInt(data instanceof Uint8Array ? data.byteLength : data.size);
    if (size !== undefined && size !== length) {
      throw new TypeError(`size says ${size} bytes and the data is ${length}`);
    }
    return length;
  }
  if (size === undefined) {
    throw new TypeError("a stream has no known length: pass options.size, in bytes");
  }
  return size;
}

/**
 * Download a file from a channel's S3 file area into `options.dest`: sign the
 * download ({@link initS3FileDownload}) and stream the file
 * ({@link downloadS3FileData}), in one call.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export function downloadS3File(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  options: DownloadS3FileOptions & { readonly dest: ByteSink },
): Promise<void>;
/**
 * Download a file from a channel's S3 file area into memory: sign the download
 * ({@link initS3FileDownload}) and read the file ({@link downloadS3FileData}),
 * in one call. With `options.dest` the bytes go into that `ByteSink` instead
 * and nothing is held, which is the way to fetch a large file.
 *
 * A file that is not there is an {@link S3TransferError} with status 404. Paths
 * and refusals are as for {@link uploadS3File}.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export function downloadS3File(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  options?: DownloadS3FileOptions,
): Promise<Uint8Array>;
export async function downloadS3File(
  client: S3CapableClient,
  channelID: ChannelID,
  path: string,
  options: DownloadS3FileOptions = {},
): Promise<Uint8Array | void> {
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
  assertMaxSize(maxSize);
  if (options.seekPosition !== undefined && options.seekPosition < 0n) {
    throw new RangeError(`seekPosition is a non-negative offset, not ${options.seekPosition}`);
  }
  const info = await initS3FileDownload(client, channelID, path, options);
  if (options.dest !== undefined) {
    await downloadS3FileData(info, options.dest, options);
    return;
  }
  const response = await openDownload(info, options);
  const skip = skipFor(response, options);
  const rawLength = response.headers.get("content-length");
  const announced =
    rawLength === null || rawLength.trim() === "" ? Number.NaN : Number(rawLength.trim());
  if (Number.isFinite(announced) && announced - Number(skip) > maxSize) {
    await response.body?.cancel().catch(() => {});
    throw new S3TransferError(
      `the download is ${announced - Number(skip)} bytes, over the ${maxSize} bytes maxSize allows in memory`,
    );
  }
  const chunks: Uint8Array[] = [];
  let held = 0;
  const sink = new WritableStream<Uint8Array>({
    write(chunk) {
      held += chunk.byteLength;
      // A storage that announced no length is held to the limit as it sends.
      if (held > maxSize) {
        throw new S3TransferError(
          `the download is over the ${maxSize} bytes maxSize allows in memory`,
        );
      }
      chunks.push(chunk);
    },
  });
  await writeBody(`the download of ${info.path}`, response, sink, skip, options);
  return concatChunks(chunks, held);
}
