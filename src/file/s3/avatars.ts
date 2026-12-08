/**
 * Avatars and icons on a TeamSpeak 6 server with S3 file transfer: channel 0's
 * S3 object paths and the transfers behind them.
 *
 * Measured on TeamSpeak 6 6.0.0-beta14 alongside the official TeamSpeak 6
 * client. Unlike classic file transfer — where the server renames an uploaded
 * avatar to the uploader's `avatarFileName` and maps `/icon_<id>` into channel
 * 0's `icons` directory — S3 presigning uses the requested key verbatim as the
 * storage object path under channel 0:
 *
 * - Avatars live at channel 0's root: `/<avatarFileName(uid)>`
 *   ({@link s3AvatarPath}).
 * - Icons live under channel 0's `icons` directory: `/icons/<iconFileName(id)>`
 *   ({@link s3IconPath}).
 *
 * The classic avatars and icons are a separate store: one uploaded one way is
 * not found the other.
 */

import {
  asChannelID,
  avatarFileName,
  iconFileName,
  iconIDOf,
  updateClient,
} from "@honeybbq/teamspeak";
import type { CommandOptions, IconID, UID } from "@honeybbq/teamspeak";
import { S3TransferError } from "./errors.js";
import { md5Hex } from "./md5.js";
import { deleteS3File, downloadS3File, uploadS3File } from "./s3.js";
import type { S3AvatarClient, S3AvatarOptions, S3CapableClient } from "./types.js";

const CHANNEL_ZERO = asChannelID(0n);

/**
 * The channel-0 S3 object path for a client's avatar, with a leading slash:
 * `/<avatarFileName(uid)>`.
 *
 * Matches the `path` reported by {@link listS3Files} for channel 0 and can be
 * passed directly to {@link initS3FileDownload}, {@link initS3FileUpload},
 * {@link downloadS3File}, {@link uploadS3File} or {@link deleteS3File}. Throws
 * a `TypeError` when `uid` is not valid base64.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export function s3AvatarPath(uid: UID | string): string {
  return `/${avatarFileName(uid)}`;
}

/**
 * The channel-0 S3 object path for an icon, with a leading slash:
 * `/icons/<iconFileName(id)>` (`/icons/icon_<id>`).
 *
 * Matches the object layout used by the official TeamSpeak 6 client and the
 * `path` reported by {@link listS3Files} for channel 0, and can be passed
 * directly to {@link initS3FileDownload}, {@link initS3FileUpload},
 * {@link downloadS3File}, {@link uploadS3File} or {@link deleteS3File}.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export function s3IconPath(id: IconID): string {
  return `/icons/${iconFileName(id)}`;
}

/** The bytes at `path` in channel 0, or undefined when the storage has no file there. */
export async function downloadS3ChannelZeroAsset(
  client: S3CapableClient,
  path: string,
  options: S3AvatarOptions & { readonly maxSize?: number | undefined },
): Promise<Uint8Array | undefined> {
  try {
    return await downloadS3File(client, CHANNEL_ZERO, path, options);
  } catch (error) {
    if (error instanceof S3TransferError && error.status === 404) return undefined;
    throw error;
  }
}

/**
 * Upload `data` as this client's avatar over S3 and set `client_flag_avatar`
 * to its MD5, so that other clients see the change in a `clientUpdated` event.
 * Returns the MD5, lower-case hex.
 *
 * On the wire: an upload signed for {@link s3AvatarPath} (`/<avatarFileName(uid)>`)
 * in channel 0, the bytes to the storage, the server told the upload is done,
 * then `clientupdate client_flag_avatar=<md5>`. An avatar already there is
 * replaced.
 *
 * The size limit is the permission `i_client_max_avatar_filesize`, 200000
 * bytes by default; over it, the signing is refused with 2049 (invalid file
 * permissions) and nothing is sent or changed. A file of exactly the limit
 * passes.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function uploadS3Avatar(
  client: S3AvatarClient,
  data: Uint8Array,
  options: S3AvatarOptions = {},
): Promise<string> {
  const md5 = md5Hex(data);
  await uploadS3File(client, CHANNEL_ZERO, s3AvatarPath(client.uid), data, options);
  await updateClient(client, { avatar: md5 }, options);
  return md5;
}

/**
 * The bytes of the S3 avatar of the client with this unique id, or undefined
 * when the storage has none for it (a download of {@link s3AvatarPath} in
 * channel 0, answered 404).
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export function downloadS3Avatar(
  client: S3CapableClient,
  uid: UID | string,
  options: S3AvatarOptions = {},
): Promise<Uint8Array | undefined> {
  return downloadS3ChannelZeroAsset(client, s3AvatarPath(uid), options);
}

/**
 * Remove this client's own S3 avatar: delete {@link s3AvatarPath} in channel 0,
 * then empty `client_flag_avatar`, which the delete leaves as it was. A client
 * may delete its own avatar only: another's is refused with 2568. Resolves
 * whether or not there was an avatar, as the storage's delete does.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function removeS3Avatar(
  client: S3AvatarClient,
  options: CommandOptions = {},
): Promise<void> {
  await deleteS3File(client, CHANNEL_ZERO, s3AvatarPath(client.uid), options);
  await updateClient(client, { avatar: "" }, options);
}

/**
 * Upload `data` as an icon over S3 and return its id, the CRC-32 of the bytes
 * (`iconIDOf`): an upload signed for {@link s3IconPath} (`/icons/icon_<id>`) in
 * channel 0, the bytes to the storage, and the server told the upload is done.
 * Pass the id to `setChannelIcon`, `setServerGroupIcon`,
 * `setChannelGroupIcon`, `setClientIcon` or `setServerIcon`.
 *
 * Needs `b_icon_manage`, and the size limit is `i_max_icon_filesize`, 8192
 * bytes for a Server Admin: without the one, or over the other, the signing is
 * refused with 2049 (invalid file permissions). When channel 0 already lists
 * other files (such as an avatar) and has no `/icons/` entry yet, TeamSpeak 6
 * also checks `i_ft_directory_create_power` (75 for a Server Admin) and refuses
 * with 2049 without it.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function uploadS3Icon(
  client: S3CapableClient,
  data: Uint8Array,
  options: S3AvatarOptions = {},
): Promise<IconID> {
  const id = iconIDOf(data);
  await uploadS3File(client, CHANNEL_ZERO, s3IconPath(id), data, options);
  return id;
}

/**
 * The bytes of an S3 icon ({@link s3IconPath}, `/icons/icon_<id>` in channel
 * 0), or undefined when the storage has no file for the id.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export function downloadS3Icon(
  client: S3CapableClient,
  id: IconID,
  options: S3AvatarOptions = {},
): Promise<Uint8Array | undefined> {
  return downloadS3ChannelZeroAsset(client, s3IconPath(id), options);
}

/**
 * Remove an S3 icon's file ({@link s3IconPath}, `/icons/icon_<id>` in channel
 * 0). Needs `b_icon_manage` (2568 without it). A channel, group or client that
 * still names the icon keeps the id; removing a file that is not there
 * succeeds.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export async function removeS3Icon(
  client: S3CapableClient,
  id: IconID,
  options: CommandOptions = {},
): Promise<void> {
  await deleteS3File(client, CHANNEL_ZERO, s3IconPath(id), options);
}
