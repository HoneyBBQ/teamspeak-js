import type {
  ByteSink,
  ByteSource,
  ChannelID,
  CommandOptions,
  IconID,
  UID,
} from "@honeybbq/teamspeak";
import {
  downloadS3ChannelZeroAsset,
  removeS3Avatar,
  removeS3Icon,
  s3AvatarPath,
  s3IconPath,
  uploadS3Avatar,
  uploadS3Icon,
} from "./avatars.js";
import {
  assertMaxSize,
  deleteS3File,
  downloadS3File,
  listS3Files,
  renameS3File,
  renameS3Files,
  uploadS3File,
} from "./s3.js";
import type {
  DownloadS3FileOptions,
  S3AvatarClient,
  S3AvatarOptions,
  S3CapableClient,
  S3Defaults,
  S3FileEntry,
  S3FileOptions,
  S3FileRename,
  S3TransferOptions,
  UploadS3FileOptions,
} from "./types.js";

/**
 * A bound handle for TeamSpeak 6 S3 file transfers, channel-0 avatars and
 * channel-0 icons.
 *
 * Bind your egress `fetch`, `allowInsecureHttp` policy and `maxSize` limit once
 * at the composition root and pass the `S3Files` handle to the rest of the
 * application so no call site can forget to supply a controlled `fetch` and
 * accidentally fall back to ambient global egress. Per-call options still
 * override the bound defaults when explicitly specified.
 *
 * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
 * change in a minor release.
 */
export class S3Files<C extends S3CapableClient = S3CapableClient> {
  readonly #client: C;
  readonly #defaults: S3Defaults;

  /**
   * Create a bound S3 file transfer handle for `client` with optional default
   * egress and memory-limit policy.
   */
  constructor(client: C, defaults?: S3Defaults) {
    if (defaults?.maxSize !== undefined) {
      assertMaxSize(defaults.maxSize);
    }
    this.#client = client;
    this.#defaults = {
      fetch: defaults?.fetch,
      allowInsecureHttp: defaults?.allowInsecureHttp,
      maxSize: defaults?.maxSize,
    };
  }

  #withTransferDefaults<T extends S3TransferOptions>(options?: T): T {
    return {
      ...options,
      fetch: options?.fetch ?? this.#defaults.fetch,
      allowInsecureHttp: options?.allowInsecureHttp ?? this.#defaults.allowInsecureHttp,
    } as T;
  }

  /**
   * Upload a file into a channel's S3 file area using the bound defaults.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  upload(
    channelID: ChannelID,
    path: string,
    data: ByteSource,
    options?: UploadS3FileOptions,
  ): Promise<void> {
    return uploadS3File(this.#client, channelID, path, data, this.#withTransferDefaults(options));
  }

  /**
   * Download a file from a channel's S3 file area into `options.dest` using the
   * bound defaults.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  download(
    channelID: ChannelID,
    path: string,
    options: DownloadS3FileOptions & { readonly dest: ByteSink },
  ): Promise<void>;
  /**
   * Download a file from a channel's S3 file area into memory using the bound
   * defaults.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  download(
    channelID: ChannelID,
    path: string,
    options?: DownloadS3FileOptions,
  ): Promise<Uint8Array>;
  download(
    channelID: ChannelID,
    path: string,
    options?: DownloadS3FileOptions,
  ): Promise<Uint8Array | void> {
    const merged: DownloadS3FileOptions = {
      ...options,
      fetch: options?.fetch ?? this.#defaults.fetch,
      allowInsecureHttp: options?.allowInsecureHttp ?? this.#defaults.allowInsecureHttp,
      maxSize: options?.maxSize ?? this.#defaults.maxSize,
    };
    if (merged.dest !== undefined) {
      return downloadS3File(
        this.#client,
        channelID,
        path,
        merged as DownloadS3FileOptions & { readonly dest: ByteSink },
      );
    }
    return downloadS3File(this.#client, channelID, path, merged);
  }

  /**
   * List every file in a channel's S3 file area.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  list(channelID: ChannelID, options?: S3FileOptions): Promise<S3FileEntry[]> {
    return listS3Files(this.#client, channelID, options);
  }

  /**
   * Delete one or more files from a channel's S3 file area.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  delete(
    channelID: ChannelID,
    paths: string | readonly string[],
    options?: S3FileOptions,
  ): Promise<void> {
    return deleteS3File(this.#client, channelID, paths, options);
  }

  /**
   * Rename or move one file within a channel's S3 file area.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  rename(
    channelID: ChannelID,
    oldPath: string,
    newPath: string,
    options?: S3FileOptions,
  ): Promise<void> {
    return renameS3File(this.#client, channelID, oldPath, newPath, options);
  }

  /**
   * Rename several files within a channel's S3 file area in one command.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  renameMany(
    channelID: ChannelID,
    renames: readonly S3FileRename[],
    options?: S3FileOptions,
  ): Promise<void> {
    return renameS3Files(this.#client, channelID, renames, options);
  }

  /**
   * Upload `data` as this client's avatar over S3 and update
   * `client_flag_avatar`. Requires the bound client to expose `uid`
   * ({@link S3AvatarClient}).
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  uploadAvatar(
    this: S3Files<S3AvatarClient>,
    data: Uint8Array,
    options?: S3AvatarOptions,
  ): Promise<string> {
    return uploadS3Avatar(this.#client, data, this.#withTransferDefaults(options));
  }

  /**
   * Download the S3 avatar of the client with `uid`, or `undefined` on 404.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  downloadAvatar(uid: UID | string, options?: S3AvatarOptions): Promise<Uint8Array | undefined> {
    return downloadS3ChannelZeroAsset(this.#client, s3AvatarPath(uid), {
      ...this.#withTransferDefaults(options),
      maxSize: this.#defaults.maxSize,
    });
  }

  /**
   * Remove this client's own S3 avatar and clear `client_flag_avatar`.
   * Requires the bound client to expose `uid` ({@link S3AvatarClient}).
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  removeAvatar(this: S3Files<S3AvatarClient>, options?: CommandOptions): Promise<void> {
    return removeS3Avatar(this.#client, options);
  }

  /**
   * Upload `data` as an icon under `/icons/icon_<id>` in channel 0 over S3 and
   * return its CRC-32 {@link IconID}.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  uploadIcon(data: Uint8Array, options?: S3AvatarOptions): Promise<IconID> {
    return uploadS3Icon(this.#client, data, this.#withTransferDefaults(options));
  }

  /**
   * Download an S3 icon from `/icons/icon_<id>` in channel 0, or `undefined`
   * on 404.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  downloadIcon(id: IconID, options?: S3AvatarOptions): Promise<Uint8Array | undefined> {
    return downloadS3ChannelZeroAsset(this.#client, s3IconPath(id), {
      ...this.#withTransferDefaults(options),
      maxSize: this.#defaults.maxSize,
    });
  }

  /**
   * Remove an S3 icon's file at `/icons/icon_<id>` in channel 0.
   *
   * @experimental Part of the `@honeybbq/teamspeak/file/s3` entry, which may
   * change in a minor release.
   */
  removeIcon(id: IconID, options?: CommandOptions): Promise<void> {
    return removeS3Icon(this.#client, id, options);
  }
}
