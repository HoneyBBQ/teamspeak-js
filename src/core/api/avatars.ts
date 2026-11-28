/**
 * Avatars: the file name an avatar is stored under, and removing one's own
 * avatar.
 *
 * An avatar is a file in channel 0's file area, and the server does not keep it
 * under the name it was uploaded with: it renames the file after the client
 * that owns it. See `uploadAvatar` and `downloadAvatar` in the client entry
 * point for the transfer itself.
 */

import { asChannelID } from "../command/ids.js";
import type { UID } from "../command/ids.js";
import type { CommandExecutor, CommandOptions } from "../command/request.js";
import { ErrorCode } from "../errorcode.js";
import { ServerError } from "../errors.js";
import { deleteFile } from "./files.js";

const CHANNEL_ZERO = asChannelID(0n);

/** The letters a nibble is spelled with: `a` for 0 up to `p` for 15. */
const NIBBLE_LETTERS = "abcdefghijklmnop";

/**
 * The name the server stores a client's avatar under, in channel 0's file
 * area, without a leading slash: `avatar_` followed by the client's unique id
 * spelled in the letters `a` to `p`.
 *
 * The unique id is base64 of a hash of the client's public key, 20 bytes
 * (SHA-1) on TeamSpeak 3 and 32 bytes (SHA-256) on TeamSpeak 6. Each byte
 * becomes two letters, its high nibble first, each nibble `a` plus its value.
 * The name is therefore 40 letters on TeamSpeak 3 and 64 on TeamSpeak 6. It is
 * the same value the server reports as `client_base64HashClientUID`.
 *
 * It is never the MD5 name an avatar is uploaded under (`/avatar_<md5>`), so
 * downloading by that name fails: with 2051 on TeamSpeak 6, 2054 on
 * TeamSpeak 3. Throws a TypeError for a unique id that is not base64.
 */
export function avatarFileName(uid: UID | string): string {
  if (uid === "" || !/^[A-Za-z0-9+/]*={0,2}$/.test(uid)) {
    throw new TypeError("a unique id is base64 text");
  }
  let letters = "";
  for (const char of atob(uid)) {
    const byte = char.charCodeAt(0);
    letters += NIBBLE_LETTERS[byte >> 4]! + NIBBLE_LETTERS[byte & 15]!;
  }
  return `avatar_${letters}`;
}

/**
 * Remove this client's own avatar: `ftdeletefile cid=0 name=/avatar_`, which,
 * as measured on both servers, deletes the caller's stored avatar file and
 * empties `client_flag_avatar`. Deleting the file by its stored name was
 * refused with 1540, and TS6's `clientavatardeleted` (given `cluid`) answered
 * OK without removing it; this is the removal that worked.
 * Resolves with true when an avatar was removed, false when there was none
 * (error 2054).
 */
export async function removeAvatar(
  client: CommandExecutor,
  options?: CommandOptions,
): Promise<boolean> {
  try {
    await deleteFile(client, CHANNEL_ZERO, "/avatar_", options);
    return true;
  } catch (error) {
    if (error instanceof ServerError && error.code === ErrorCode.FileInvalidPath) return false;
    throw error;
  }
}
