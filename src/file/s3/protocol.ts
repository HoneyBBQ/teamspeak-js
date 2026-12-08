/**
 * TeamSpeak 6 S3 file transfer wire names and voice-protocol response shapes.
 *
 * Every S3 command carries its own {@link ResponseSpec} via `withVoiceResponse`
 * so `@honeybbq/teamspeak/file/s3` works independently of the core response
 * table.
 */

import type { CommandRequest } from "@honeybbq/teamspeak";
import { withVoiceResponse } from "../../core/internal.js";
import type { ResponseSpec } from "../../core/internal.js";

/**
 * The names of the TeamSpeak 6 S3 file transfer commands, for matching
 * `CommandRequest.command` in command middleware.
 *
 * Voice protocol only, TeamSpeak 6 only; undocumented by TeamSpeak.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export const S3CommandName = {
  /** `s3ft_deletefile`: Deletes one file from a channel's S3 file area, answered by `notify_s3ft_delete`. */
  DeleteFile: "s3ft_deletefile",
  /** `s3ft_deletefiles`: Deletes several files from channels' S3 file areas, one row per file with its own `chid`, answered by `notify_s3ft_delete`. */
  DeleteFiles: "s3ft_deletefiles",
  /** `s3ft_getpresignedurl`: Asks for presigned URLs to upload (`PUT`) or download (`GET`) files in a channel's S3 file area, answered by `notify_presigned_urls`. */
  GetPresignedURL: "s3ft_getpresignedurl",
  /** `s3ft_list_files`: Lists the files in a channel's S3 file area, answered by `notify_s3ft_file_list`. */
  ListFiles: "s3ft_list_files",
  /** `s3ft_renamefile`: Renames one file in a channel's S3 file area (`key_old` to `key_new`), answered by `notify_s3ft_rename`. */
  RenameFile: "s3ft_renamefile",
  /** `s3ft_renamefiles`: Renames several files, one row per file with its own `chid`, answered by one `notify_s3ft_rename`. */
  RenameFiles: "s3ft_renamefiles",
  /** `s3ft_upload_done_notification`: Tells the server an upload to a channel's S3 file area is done, so it reads the channel's file list from the storage again; answered by `notify_s3ft_upload_done`. */
  UploadDoneNotification: "s3ft_upload_done_notification",
} as const;
Object.freeze(S3CommandName);

/**
 * One of {@link S3CommandName}.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export type S3CommandName = (typeof S3CommandName)[keyof typeof S3CommandName];

/**
 * The names of the TeamSpeak 6 S3 file transfer notifications, for matching
 * `NotificationEvent.name`.
 *
 * TeamSpeak 6 only; undocumented by TeamSpeak.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export const S3NotificationName = {
  /** `notify_presigned_urls`: Reply to `s3ft_getpresignedurl`: one row per presigned URL, with the `key` it is for. The URL is a credential for the file until it expires. */
  PresignedURLs: "notify_presigned_urls",
  /** `notify_s3ft_delete`: Reply to `s3ft_deletefile` and `s3ft_deletefiles`: `success` is 1 when the server deleted the file from its storage, 0 when it could not. */
  Delete: "notify_s3ft_delete",
  /** `notify_s3ft_file_list`: Reply to `s3ft_list_files`: the channel's files, as base64 JSON in `b64_json`, empty when there are none. */
  FileList: "notify_s3ft_file_list",
  /** `notify_s3ft_rename`: Reply to `s3ft_renamefile` and `s3ft_renamefiles`: `success` is 1 when the server renamed the file, for a batch the batch's last one, and 0 when it did not. */
  Rename: "notify_s3ft_rename",
  /** `notify_s3ft_upload_done`: Reply to `s3ft_upload_done_notification`: `success` is 1 when the server read the channel's file list from its storage again, 0 when it could not. */
  UploadDone: "notify_s3ft_upload_done",
} as const;
Object.freeze(S3NotificationName);

/**
 * One of {@link S3NotificationName}.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export type S3NotificationName = (typeof S3NotificationName)[keyof typeof S3NotificationName];

/**
 * A TeamSpeak 6 S3 file transfer command, answered by a notification that
 * echoes the command's own `return_code`. Measured on TeamSpeak 6
 * 6.0.0-beta13.1; TeamSpeak 3 has none of these commands.
 */
function s3Spec(answer: S3NotificationName, endsCommand?: true): ResponseSpec {
  return {
    correlated: {
      notifications: [answer],
      key: "return_code",
      ...(endsCommand ? { endsCommand } : {}),
    },
  };
}

const S3_RESPONSES: Readonly<Record<S3CommandName, ResponseSpec>> = {
  // Each row of the answer is one presigned URL, sent ahead of the `error`.
  [S3CommandName.GetPresignedURL]: s3Spec(S3NotificationName.PresignedURLs),
  // The answer carries `success`; no `error` follows it, but a refusal (2568
  // for a client without delete power) is an `error` and no answer.
  [S3CommandName.DeleteFile]: s3Spec(S3NotificationName.Delete, true),
  // One answer for the whole batch, with no `error` after it.
  [S3CommandName.DeleteFiles]: s3Spec(S3NotificationName.Delete, true),
  // The file list, as one base64 JSON field, sent ahead of the `error`.
  [S3CommandName.ListFiles]: s3Spec(S3NotificationName.FileList),
  // The answer carries `success`, and no `error` follows it; a refusal (2568
  // for a client without rename power) is an `error` and no answer.
  [S3CommandName.RenameFile]: s3Spec(S3NotificationName.Rename, true),
  // One answer for the whole batch, whose `success` is the last rename's.
  [S3CommandName.RenameFiles]: s3Spec(S3NotificationName.Rename, true),
  // The answer carries `success`, and no `error` follows it.
  [S3CommandName.UploadDoneNotification]: s3Spec(S3NotificationName.UploadDone, true),
};

/** Attach the voice-protocol {@link ResponseSpec} for an S3 command request. */
export function s3Request(
  command: S3CommandName,
  request: Omit<CommandRequest, "command">,
): CommandRequest {
  return withVoiceResponse({ command, ...request }, S3_RESPONSES[command]);
}
