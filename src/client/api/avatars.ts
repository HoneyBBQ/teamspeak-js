/**
 * Avatars and icons: the file transfers behind them.
 *
 * Both live in channel 0's file area, so each helper negotiates a transfer
 * (`ftinitupload`, `ftinitdownload`) and moves the bytes over the client's own
 * file transfer connection, as `Client.uploadFileData` does. `removeAvatar` and
 * `removeIcon` live in `@honeybbq/teamspeak`.
 */

import { createHash } from "node:crypto";
import { Readable, Writable } from "node:stream";
import {
  ErrorCode,
  ServerError,
  asChannelID,
  avatarFileName,
  iconFileName,
  iconIDOf,
  initFileDownload,
  initFileUpload,
  stopFileTransfer,
  updateClient,
} from "@honeybbq/teamspeak";
import type { CommandOptions, IconID, UID } from "@honeybbq/teamspeak";
import type { Client } from "../client.js";
import { FileTransferError } from "../errors.js";
import type { FileTransferOptions } from "../transfer.js";
import { DEFAULT_MAX_SIZE, byteChunks, verifyStored, withDialCleanup } from "./upload-checks.js";

/** Options for the avatar and icon transfers. */
export interface AvatarTransferOptions
  extends CommandOptions, Pick<FileTransferOptions, "idleTimeoutMs" | "trace"> {
  /**
   * The most bytes to hold in memory when downloading an avatar or icon;
   * 268435456 (256 MiB) by default. A larger download is refused with a
   * {@link FileTransferError} before any byte is read, and the transfer the
   * server negotiated is stopped.
   */
  readonly maxSize?: number | undefined;
}

const CHANNEL_ZERO = asChannelID(0n);

function commandPart(options: AvatarTransferOptions): CommandOptions {
  return {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    ...(options.onSent === undefined ? {} : { onSent: options.onSent }),
  };
}

function transferPart(
  options: AvatarTransferOptions,
): Pick<FileTransferOptions, "signal" | "idleTimeoutMs" | "trace"> {
  return {
    signal: options.signal,
    idleTimeoutMs: options.idleTimeoutMs,
    trace: options.trace,
  };
}

async function download(
  client: Client,
  name: string,
  options: AvatarTransferOptions,
): Promise<Uint8Array | undefined> {
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
  if (!Number.isFinite(maxSize) || maxSize < 0) {
    throw new RangeError(`maxSize is a non-negative number of bytes, not ${String(maxSize)}`);
  }
  let info;
  try {
    info = await initFileDownload(client, CHANNEL_ZERO, name, commandPart(options));
  } catch (error) {
    // TeamSpeak 6 answers 2051 for a file that is not there, TeamSpeak 3 2054.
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
  const chunks: Buffer[] = [];
  let held = 0;
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      held += chunk.length;
      if (held > maxSize) {
        done(
          new FileTransferError(
            `the download is over the ${maxSize} bytes maxSize allows in memory`,
          ),
        );
        return;
      }
      chunks.push(chunk);
      done();
    },
  });
  await withDialCleanup(client, info.serverFileTransferID, () =>
    client.downloadFileData(client.host, info, sink, transferPart(options)),
  );
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * Upload `data` as this client's avatar and set `client_flag_avatar` to its
 * MD5, so that other clients see the change in a `clientUpdated` event.
 *
 * On the wire: `ftinitupload cid=0 name=/avatar_<md5 hex>` with `overwrite=1`,
 * the bytes over the file transfer port, then
 * `clientupdate client_flag_avatar=<md5>`. The server does not keep the file under the MD5
 * name: it stores it as {@link avatarFileName} of the client's unique id (20
 * bytes of SHA-1 on TeamSpeak 3, 32 of SHA-256 on TeamSpeak 6). Returns the
 * MD5, lower-case hex.
 *
 * The size limit is the permission `i_client_max_avatar_filesize`, 200000
 * bytes for a Server Admin; over it, the negotiation fails with a ServerError
 * 2565 (invalid size) and nothing is sent or changed. A file of exactly the
 * limit passes.
 */
export async function uploadAvatar(
  client: Client,
  data: Uint8Array,
  options: AvatarTransferOptions = {},
): Promise<string> {
  const md5 = createHash("md5").update(data).digest("hex");
  const cmd = commandPart(options);
  const info = await initFileUpload(client, CHANNEL_ZERO, `/avatar_${md5}`, BigInt(data.length), {
    overwrite: true,
    ...cmd,
  });
  await withDialCleanup(client, info.serverFileTransferID, () =>
    client.uploadFileData(
      client.host,
      info,
      Readable.from(byteChunks(data)),
      transferPart(options),
    ),
  );
  // Stored under a name the server derives from the uploader's uid, not the
  // one asked for (measured on TeamSpeak 3 3.13.8 and TeamSpeak 6 6.0.0).
  await verifyStored(
    client,
    CHANNEL_ZERO,
    `/${avatarFileName(client.uid)}`,
    BigInt(data.length),
    cmd,
  );
  await updateClient(client, { avatar: md5 }, cmd);
  return md5;
}

/**
 * The bytes of the avatar of the client with this unique id, or undefined when
 * the server has no avatar file for it (`ftinitdownload cid=0` with the name
 * from {@link avatarFileName}; error 2051 on TeamSpeak 6, 2054 on
 * TeamSpeak 3). Setting the flag empty alone leaves the file in place;
 * `removeAvatar` in `@honeybbq/teamspeak` deletes it.
 */
export function downloadAvatar(
  client: Client,
  uid: UID | string,
  options: AvatarTransferOptions = {},
): Promise<Uint8Array | undefined> {
  return download(client, `/${avatarFileName(uid)}`, options);
}

/**
 * Upload `data` as an icon and return its id, the CRC-32 of the bytes
 * ({@link iconIDOf}).
 *
 * On the wire: `ftinitupload cid=0 name=/icon_<id>` with `overwrite=1`, then
 * the bytes; the server keeps it in channel 0's `icons` directory. The id is
 * not checked by the server against the bytes, and the file does not
 * reference anything by itself: pass the id to `setChannelIcon`, `setServerGroupIcon`,
 * `setChannelGroupIcon`, `setClientIcon` or `setServerIcon`.
 *
 * Needs `b_icon_manage` (error 2568 without it). The size limit is
 * `i_max_icon_filesize`, 8192 bytes for a Server Admin; over it, the
 * negotiation fails with a ServerError 2565 (invalid size).
 */
export async function uploadIcon(
  client: Client,
  data: Uint8Array,
  options: AvatarTransferOptions = {},
): Promise<IconID> {
  const id = iconIDOf(data);
  const path = `/${iconFileName(id)}`;
  const cmd = commandPart(options);
  const info = await initFileUpload(client, CHANNEL_ZERO, path, BigInt(data.length), {
    overwrite: true,
    ...cmd,
  });
  await withDialCleanup(client, info.serverFileTransferID, () =>
    client.uploadFileData(
      client.host,
      info,
      Readable.from(byteChunks(data)),
      transferPart(options),
    ),
  );
  await verifyStored(client, CHANNEL_ZERO, path, BigInt(data.length), cmd);
  return id;
}

/** The bytes of an icon, or undefined when the server has no file for the id. */
export function downloadIcon(
  client: Client,
  id: IconID,
  options: AvatarTransferOptions = {},
): Promise<Uint8Array | undefined> {
  return download(client, `/${iconFileName(id)}`, options);
}
