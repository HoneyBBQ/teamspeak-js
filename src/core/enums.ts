/**
 * Enumerations the server reports and accepts as small integers or fixed
 * strings.
 *
 * Each is an object of named values plus a type of the same name, the way
 * `Reason` is: the object names the values (`GroupType.Regular`), the type
 * restricts a parameter to them.
 *
 * Parameters take the type; parsed results carry a plain `number` or `string`,
 * since a server may send a value newer than this table — compare it against
 * the names (`group.type === GroupType.Query`).
 *
 * The values are the server's own, plain numbers and strings, so they are what
 * to store: one written to JSON or a database reads back unchanged. A value read
 * back is a `number` or `string` to TypeScript; {@link isValueOf} narrows it to
 * the table's type before it is passed as a parameter.
 *
 * Every table, and `ErrorCode` and `Reason` with them, may gain members in a
 * minor release: a `switch` over one needs a default case.
 */

/** What kind of group a server or channel group is (`type`). */
export const GroupType = {
  /**
   * A template: the server copies it to create the groups of a new virtual
   * server, and no client can be a member.
   */
  Template: 0,
  /** An ordinary group that voice clients join. */
  Regular: 1,
  /** A group for ServerQuery clients. */
  Query: 2,
} as const;
Object.freeze(GroupType);

/** A group type. */
export type GroupType = (typeof GroupType)[keyof typeof GroupType];

/** Where a group's name is shown beside a member's nickname (`namemode`). */
export const GroupNameMode = {
  /** No group name is shown. */
  Hidden: 0,
  /** The group name is shown before the nickname. */
  Before: 1,
  /** The group name is shown after the nickname. */
  After: 2,
} as const;
Object.freeze(GroupNameMode);

/** A group name mode. */
export type GroupNameMode = (typeof GroupNameMode)[keyof typeof GroupNameMode];

/** How a server's host message is to be shown (`virtualserver_hostmessage_mode`). */
export const HostMessageMode = {
  /** Show nothing. */
  None: 0,
  /** Show the message in the log. */
  Log: 1,
  /** Show the message in a modal dialog. */
  Modal: 2,
  /** Show the message in a modal dialog, then disconnect. */
  ModalQuit: 3,
} as const;
Object.freeze(HostMessageMode);

/** A host message mode. */
export type HostMessageMode = (typeof HostMessageMode)[keyof typeof HostMessageMode];

/** Which kind of group a privilege key grants (`token_type`). */
export const PrivilegeKeyType = {
  /** The key grants a server group. */
  ServerGroup: 0,
  /** The key grants a channel group in one channel. */
  ChannelGroup: 1,
} as const;
Object.freeze(PrivilegeKeyType);

/** A privilege key type. */
export type PrivilegeKeyType = (typeof PrivilegeKeyType)[keyof typeof PrivilegeKeyType];

/** What an API key may do (`scope`). */
export const APIKeyScope = {
  /** Read-only access to the query API. */
  Read: "read",
  /** Read and change what a query client may change. */
  Write: "write",
  /** Everything the owner may do, including managing API keys. */
  Manage: "manage",
} as const;
Object.freeze(APIKeyScope);

/** An API key scope. */
export type APIKeyScope = (typeof APIKeyScope)[keyof typeof APIKeyScope];

/**
 * Which regular groups a permission change reaches on every virtual server:
 * the groups whose `i_group_auto_update_type` permission has this value
 * (`sgtype`).
 */
export const GroupAutoUpdateType = {
  /** The channel guest groups. */
  ChannelGuest: 10,
  /** The server guest groups. */
  ServerGuest: 15,
  /** The query guest groups. */
  QueryGuest: 20,
  /** The channel voice groups. */
  ChannelVoice: 25,
  /** The server normal groups. */
  ServerNormal: 30,
  /** The channel operator groups. */
  ChannelOperator: 35,
  /** The channel admin groups. */
  ChannelAdmin: 40,
  /** The server admin groups. */
  ServerAdmin: 45,
  /** The query admin groups. */
  QueryAdmin: 50,
} as const;
Object.freeze(GroupAutoUpdateType);

/** A group auto update type. */
export type GroupAutoUpdateType = (typeof GroupAutoUpdateType)[keyof typeof GroupAutoUpdateType];

/** What kind of connection a client is (`client_type`). */
export const ClientType = {
  /** A voice client, such as the TeamSpeak application or this SDK's client. */
  Voice: 0,
  /** A ServerQuery client. */
  Query: 1,
} as const;
Object.freeze(ClientType);

/** A client type. */
export type ClientType = (typeof ClientType)[keyof typeof ClientType];

/** A voice codec: the one a channel uses (`channel_codec`). */
export const Codec = {
  /** Speex at 8 kHz. Current clients no longer play it. */
  SpeexNarrowband: 0,
  /** Speex at 16 kHz. Current clients no longer play it. */
  SpeexWideband: 1,
  /** Speex at 32 kHz. Current clients no longer play it. */
  SpeexUltraWideband: 2,
  /** CELT at 48 kHz. Current clients no longer play it. */
  CELTMono: 3,
  /** Opus tuned for speech, mono. */
  OpusVoice: 4,
  /** Opus tuned for music, stereo. */
  OpusMusic: 5,
} as const;
Object.freeze(Codec);

/** A voice codec. */
export type Codec = (typeof Codec)[keyof typeof Codec];

/** What a permission is set on, as `permfind` and `permoverview` report it (`t`). */
export const PermissionTarget = {
  /** A server group. */
  ServerGroup: 0,
  /** A client, server-wide. */
  Client: 1,
  /** A channel. */
  Channel: 2,
  /** A channel group, in one channel. */
  ChannelGroup: 3,
  /** A client within one channel. */
  ChannelClient: 4,
} as const;
Object.freeze(PermissionTarget);

/** A permission target. */
export type PermissionTarget = (typeof PermissionTarget)[keyof typeof PermissionTarget];

/** Where a text message goes (`targetmode`), as text message events report it. */
export const TextMessageTarget = {
  /** A private message to one client. */
  Client: 1,
  /** A message to the sender's current channel. */
  Channel: 2,
  /** A message to everyone on the virtual server. */
  Server: 3,
} as const;
Object.freeze(TextMessageTarget);

/** A text message target. */
export type TextMessageTarget = (typeof TextMessageTarget)[keyof typeof TextMessageTarget];

/** A server log severity, matching the server's own levels (`loglevel`). */
export const LogLevel = {
  /** An error. */
  Error: 1,
  /** A warning. */
  Warning: 2,
  /** Debugging detail. */
  Debug: 3,
  /** Routine information. */
  Info: 4,
} as const;
Object.freeze(LogLevel);

/** A log level. */
export type LogLevel = (typeof LogLevel)[keyof typeof LogLevel];

/**
 * How a banner image is fitted to its space: a channel's (`channel_banner_mode`)
 * and the server's host banner (`virtualserver_hostbanner_mode`).
 */
export const BannerMode = {
  /** Show the image at its own size. */
  NoAdjust: 0,
  /** Scale the image to fill its space, ignoring its aspect ratio. */
  AdjustIgnoreAspect: 1,
  /** Scale the image to fit its space, keeping its aspect ratio. */
  AdjustKeepAspect: 2,
} as const;
Object.freeze(BannerMode);

/** A banner mode. */
export type BannerMode = (typeof BannerMode)[keyof typeof BannerMode];

/** Whether the virtual server encrypts voice (`virtualserver_codec_encryption_mode`). */
export const CodecEncryptionMode = {
  /** Each channel decides, by its `channel_codec_is_unencrypted`. */
  PerChannel: 0,
  /** Voice is never encrypted, whatever the channel says. */
  ForcedOff: 1,
  /** Voice is always encrypted, whatever the channel says. */
  ForcedOn: 2,
} as const;
Object.freeze(CodecEncryptionMode);

/** A codec encryption mode. */
export type CodecEncryptionMode = (typeof CodecEncryptionMode)[keyof typeof CodecEncryptionMode];

/**
 * The state of a virtual server (`virtualserver_status`), as `serverlist` and
 * `whoami` report it.
 */
export const VirtualServerStatus = {
  /** Running, and voice clients can connect. */
  Online: "online",
  /** Stopped. */
  Offline: "offline",
  /** Starting up. */
  BootingUp: "booting up",
  /** Stopping. */
  ShuttingDown: "shutting down",
  /**
   * Stopped, but selected by a ServerQuery client with `-virtual` so it can be
   * configured. Voice clients cannot connect, and it returns to offline when
   * the last query client deselects it.
   */
  OnlineVirtual: "online virtual",
} as const;
Object.freeze(VirtualServerStatus);

/** A virtual server status. */
export type VirtualServerStatus = (typeof VirtualServerStatus)[keyof typeof VirtualServerStatus];

/**
 * What listens on an instance binding (`subsystem`), as `bindinglist` takes
 * and reports it.
 */
export const BindingSubsystem = {
  /** The voice port. */
  Voice: "voice",
  /** The ServerQuery port. */
  Query: "query",
  /** The file transfer port. */
  FileTransfer: "filetransfer",
} as const;
Object.freeze(BindingSubsystem);

/** A binding subsystem. */
export type BindingSubsystem = (typeof BindingSubsystem)[keyof typeof BindingSubsystem];

/**
 * Whether `value` is one of `table`'s values, narrowing it to the table's type.
 * For a value from outside the program, such as one read back from storage or
 * a configuration file, before it is passed where the table's type is taken:
 *
 * ```ts
 * if (!isValueOf(BannerMode, row.bannerMode)) throw new Error(`bad banner mode ${row.bannerMode}`);
 * await editChannel(client, cid, { bannerMode: row.bannerMode });
 * ```
 *
 * It takes any of the SDK's tables, of any entry point, and compares with
 * `===`: a number kept as text, `"2"`, is not the number `2`, so a value stored
 * in another form is converted first.
 */
export function isValueOf<T extends Readonly<Record<string, string | number>>>(
  table: T,
  value: unknown,
): value is T[keyof T] {
  return (Object.values(table) as unknown[]).includes(value);
}
