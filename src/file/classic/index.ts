/**
 * Classic TeamSpeak file transfer (TCP port 30033): directory and file
 * management, transfer negotiation, Web Streams data plane, channel-0 avatars
 * and icons, and the bound {@link FileTransfer} session handle.
 *
 * Works with both a voice `Client` and a TCP/SSH `QueryClient`, and runs in
 * any JavaScript runtime when a custom {@link FileTransferDialer} is supplied
 * (or when calling control commands only).
 *
 * @module @honeybbq/teamspeak/file/classic
 */

// Branded transfer IDs and negotiation results
export { asClientFileTransferID, asServerFileTransferID } from "./ids.js";
export type {
  ClientFileTransferID,
  FileDownloadInfo,
  FileUploadInfo,
  ServerFileTransferID,
} from "./ids.js";

// Errors
export { FileTransferError } from "./errors.js";

// Narrow client ports, Web Streams transport contracts, and tracing
export { FileTransferStage } from "./types.js";
export type {
  AvatarOwnerClient,
  FileClient,
  FileTransferDefaults,
  FileTransferDialDoneInfo,
  FileTransferDialStartInfo,
  FileTransferDialer,
  FileTransferDoneInfo,
  FileTransferFailedInfo,
  FileTransferOptions,
  FileTransferProgressInfo,
  FileTransferStream,
  FileTransferTrace,
} from "./types.js";

// Node.js socket adapter (zero node:* type or runtime imports)
export { fromNodeSocket } from "./node-socket.js";

// Control-plane commands and channel-0 classic paths
export {
  classicAvatarPath,
  classicIconPath,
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
export type {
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

// Data plane
export { dialFileTransfer, downloadFileData, uploadFileData } from "./transfer.js";

// One-call transfers, channel-0 avatars/icons, and bound session handle
export {
  FileTransfer,
  downloadAvatar,
  downloadFile,
  downloadIcon,
  uploadAvatar,
  uploadFile,
  uploadIcon,
} from "./high-level.js";
export type {
  AvatarTransferOptions,
  DownloadFileOptions,
  UploadFileOptions,
} from "./high-level.js";
