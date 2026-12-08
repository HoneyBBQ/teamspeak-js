/**
 * TeamSpeak 6 S3 file transfer: channel files, presigned HTTPS transfers, and
 * channel-0 S3 avatars and icons.
 *
 * Uses only ES2022, Web Streams and `fetch` (zero `node:*` imports and zero
 * `Buffer` usage), so data-plane transfers (`uploadS3FileData`,
 * `downloadS3FileData`) run in browsers, edge workers, Deno, Bun and Node.js
 * alike, while control-plane helpers take any {@link S3CapableClient}.
 *
 * ```ts
 * import { S3Files } from "@honeybbq/teamspeak/file/s3";
 *
 * const s3 = new S3Files(client);
 * await s3.upload(channelID, "/hello.txt", new TextEncoder().encode("hi"));
 * ```
 *
 * @experimental This entry point is new and may change in a minor release: the
 * TeamSpeak 6 `s3ft_*` protocol is undocumented and still settling. Pin a
 * version and read the changelog if you depend on it.
 *
 * @module @honeybbq/teamspeak/file/s3
 */

// Bound handle
export { S3Files } from "./handle.js";

// Channel and presigned storage operations
export {
  initS3FileUpload,
  initS3FileDownload,
  completeS3FileUpload,
  listS3Files,
  deleteS3File,
  renameS3File,
  renameS3Files,
  uploadS3FileData,
  downloadS3FileData,
  uploadS3File,
  downloadS3File,
} from "./s3.js";

// Channel-0 S3 avatars and icons
export {
  s3AvatarPath,
  s3IconPath,
  uploadS3Avatar,
  downloadS3Avatar,
  removeS3Avatar,
  uploadS3Icon,
  downloadS3Icon,
  removeS3Icon,
} from "./avatars.js";

// Protocol wire names
export { S3CommandName, S3NotificationName } from "./protocol.js";

// Independent S3 error hierarchy
export { S3TransferError, S3UnsupportedError } from "./errors.js";

// Narrow ports, defaults, infos and option interfaces
export type {
  S3CapableClient,
  S3AvatarClient,
  S3Defaults,
  S3FileOptions,
  S3FileUploadInfo,
  S3FileDownloadInfo,
  S3FileEntry,
  S3TransferOptions,
  S3DownloadDataOptions,
  S3UploadResult,
  CompleteS3UploadOptions,
  S3FileRename,
  UploadS3FileOptions,
  DownloadS3FileOptions,
  S3AvatarOptions,
} from "./types.js";
