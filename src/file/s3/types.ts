import type {
  ByteSink,
  ChannelID,
  CommandExecutor,
  CommandOptions,
  ServerFamily,
  UID,
} from "@honeybbq/teamspeak";

/**
 * What TeamSpeak 6 S3 file transfer needs of a client: a voice `Client`
 * satisfies this structurally, and so does any test double with these members.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3CapableClient extends CommandExecutor {
  /**
   * What the connected server is. S3 file transfer needs `extensions` to name
   * `"s3"`; `family` and `version` are reported in `S3UnsupportedError` when
   * it does not.
   */
  readonly serverCapabilities: {
    readonly family: ServerFamily;
    readonly version: string;
    readonly extensions: readonly string[];
  };
}

/**
 * A client that can upload or remove its own S3 avatar: an
 * {@link S3CapableClient} that also exposes its own unique identifier.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3AvatarClient extends S3CapableClient {
  /** This client's unique identifier on the server (`client_unique_identifier`). */
  readonly uid: UID;
}

/**
 * The channel password an S3 file command needs, and the command's own options.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3FileOptions extends CommandOptions {
  /** The channel's password, in cleartext; "" by default (`chpw`). */
  readonly password?: string | undefined;
}

/**
 * An upload the server signed: where to send the file, and what to tell the
 * server once it is stored.
 *
 * `url` is a credential: whoever holds it can write the file until it expires,
 * after the server's `s3ft-presigned-url-expiration` (300 seconds by default).
 * Keep it out of logs.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3FileUploadInfo {
  /** The channel whose file area the file goes to. */
  readonly channelID: ChannelID;
  /** The file's path from the channel's root, as the server confirmed it. */
  readonly path: string;
  /** The size in bytes the URL is signed for. The upload must send exactly this many. */
  readonly size: bigint;
  /** The presigned URL to `PUT` the file to. */
  readonly url: string;
}

/**
 * A download the server signed. `url` is a credential as an upload's is: whoever
 * holds it can read the file until it expires.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3FileDownloadInfo {
  /** The channel whose file area the file is in. */
  readonly channelID: ChannelID;
  /** The file's path from the channel's root, as the server confirmed it. */
  readonly path: string;
  /** The presigned URL to `GET` the file from. */
  readonly url: string;
}

/**
 * One file in a channel's S3 file area.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3FileEntry {
  /** The file's path from the channel's root, with a leading slash: `/docs/a.txt`. */
  readonly path: string;
  /** The size in bytes. */
  readonly size: bigint;
  /** When the storage last wrote it; undefined when the server sent no time it could read. */
  readonly modifiedAt: Date | undefined;
}

/**
 * How an S3 transfer reaches the storage.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3TransferOptions {
  /** Abandons the request; it then rejects with the signal's reason. */
  readonly signal?: AbortSignal | undefined;
  /**
   * The `fetch` the request goes through; the global `fetch` by default. Pass
   * one to route through a proxy, trust another certificate authority, time
   * or watch the request, or to test.
   */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /**
   * Allow presigned `http:` URLs in addition to `https:`. Disabled (`false`)
   * by default so cleartext URLs are refused before `fetch` is called; enable
   * only for trusted local or isolated HTTP storage. Non-HTTP(S) schemes such
   * as `file:` and `data:` are always refused.
   */
  readonly allowInsecureHttp?: boolean | undefined;
}

/**
 * Default transfer policy bound once on an `S3Files` handle at the composition
 * root so callers cannot accidentally bypass a controlled egress `fetch` or
 * memory ceiling.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3Defaults {
  /** Default `fetch` implementation used for S3 storage requests. */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /**
   * Whether presigned `http:` URLs are allowed by default; `false` unless
   * explicitly enabled.
   */
  readonly allowInsecureHttp?: boolean | undefined;
  /**
   * Default maximum number of bytes buffered in memory when downloading
   * without a `dest`; 268435456 (256 MiB) when omitted.
   */
  readonly maxSize?: number | undefined;
}

/**
 * How `downloadS3FileData` reads the file.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3DownloadDataOptions extends S3TransferOptions {
  /**
   * The byte offset to start from, to resume; 0 by default. The bytes written
   * are the file's from here to its end. The storage answers an offset at or
   * past the end with 416, as an `S3TransferError`.
   */
  readonly seekPosition?: bigint | undefined;
}

/**
 * What the storage answered to `uploadS3FileData`.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3UploadResult {
  /** The storage's ETag response header, when sent. */
  readonly etag?: string | undefined;
}

/**
 * Options for `completeS3FileUpload`.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface CompleteS3UploadOptions extends S3FileOptions {
  /** The ETag from `uploadS3FileData`, reserved for servers that verify it. */
  readonly etag?: string | undefined;
}

/**
 * One file of a `renameS3Files` batch: its path now, and the one it moves to.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3FileRename {
  /** The file's path now, from the channel's root. */
  readonly oldPath: string;
  /** The path it moves to, in the same channel. */
  readonly newPath: string;
}

/**
 * How `uploadS3File` signs and sends the file: the options of the commands and
 * those of the request. `signal` applies to both.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface UploadS3FileOptions extends S3FileOptions, S3TransferOptions {
  /**
   * The size in bytes of a stream or async iterable passed as the data, which
   * the server signs the upload for. Required for a `ReadableStream` or
   * `AsyncIterable`; for a `Uint8Array` or `Blob` it is their size, and a
   * different value here is refused.
   */
  readonly size?: bigint | number | undefined;
}

/**
 * How `downloadS3File` signs and reads the file. With a `seekPosition` the
 * bytes are the file's from there to its end.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface DownloadS3FileOptions extends S3FileOptions, S3DownloadDataOptions {
  /**
   * Write the file into this `ByteSink` (`WritableStream<Uint8Array>`) instead
   * of returning its bytes. The stream is not closed, so it may take several
   * downloads; a failed download still rejects the call.
   */
  readonly dest?: ByteSink | undefined;
  /**
   * The most bytes to hold in memory when no `dest` is given; 268435456
   * (256 MiB) by default. A larger download is refused with an
   * `S3TransferError` before its body is read.
   */
  readonly maxSize?: number | undefined;
}

/**
 * Options for the S3 avatar and icon transfers: the commands' and the requests'.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export interface S3AvatarOptions extends CommandOptions, S3TransferOptions {}
