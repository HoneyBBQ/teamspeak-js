import type {
  ChannelGroupID,
  ChannelID,
  ChannelSubscribedEvent,
  ChannelUnsubscribedEvent,
  ClientChannelGroupChangedEvent,
  ClientChatClosedEvent,
  ClientChatComposingEvent,
  ClientID,
  ServerGroupID,
  ClientServerGroupAddedEvent,
  ClientServerGroupRemovedEvent,
  ClientUpdatedEvent,
  ClientVersion,
  CommandMiddleware,
  LineMiddleware,
  Logger,
  PluginCommandEvent,
  PokeEvent,
  ReconnectOptions,
  ServerEventMap,
  SessionEventMap,
  VoiceDataEvent,
} from "@honeybbq/teamspeak";
import type { Duplex } from "node:stream";
import type { ClientTrace } from "./trace.js";
import type { ViewChangedEvent, ViewReadyEvent } from "./view.js";

// ---- Events ---------------------------------------------------------------

/**
 * The events `Client.on()` takes, and what each delivers.
 *
 * The typed events here are the first of the two layers a notification
 * reaches; the second is `notification`, which carries every notification the
 * server sends, the ones with an event here among them, after that event. So a
 * typed event is only ever added, never removed, and adding one takes nothing
 * away from the catch-all. May gain events in a minor release; code that
 * handles every event generically should expect names it does not know.
 */
export interface EventMap extends ServerEventMap, SessionEventMap {
  /** This client being poked. */
  poked: PokeEvent;
  /**
   * Audio from another client. Only decoded when there is a listener; delivered
   * to listeners directly, not to event middleware. Voice is dropped, counted
   * and reported in a warning at most every ten seconds, while more than 256
   * deliveries are waiting: a listener that cannot keep up loses audio rather
   * than memory.
   */
  voiceData: VoiceDataEvent;
  /**
   * A client's properties changing: nickname, away, mute, groups, talk power.
   * `changes` holds only what the server sent. The client keeps its record of
   * that client current before this is delivered. Only the voice protocol
   * delivers it; a TeamSpeak 3 ServerQuery connection does not.
   */
  clientUpdated: ClientUpdatedEvent;
  /**
   * A client added to a server group, with the group and who did it. The
   * client's whole new list is in the `clientUpdated` that goes with it, which
   * may arrive before or after this.
   */
  clientServerGroupAdded: ClientServerGroupAddedEvent;
  /** A client removed from a server group; see `clientServerGroupAdded`. */
  clientServerGroupRemoved: ClientServerGroupRemovedEvent;
  /**
   * A client's channel group changing in a channel, which moving it also
   * does. The client's record is refreshed when the channel is the one it is
   * in.
   */
  clientChannelGroupChanged: ClientChannelGroupChangedEvent;
  /**
   * The view being complete: the channel tree is built, the clients of the
   * channel this client joined are known, and `view.status` is `"live"`. It
   * fires once after each connection's welcome, reconnections included, and
   * after the `connected` of that connection. `connect()` does not wait for
   * it; `view.whenReady()` does.
   *
   * @experimental New in 1.x and may change in a minor release.
   */
  viewReady: ViewReadyEvent;
  /**
   * The view being newer than the last time it was reported. It follows the
   * typed events of the packets that changed the view, once for everything
   * that arrived together, and carries only the `revision`: it never replaces
   * the typed events, and says nothing of what changed. It is not sent while
   * `view.status` is `"loading"`, nor when the revision is the one `viewReady`
   * or the last `viewChanged` reported. It also reports the group lists, which
   * the server sends right after the welcome, and the view going `"stale"`.
   * Delivered to listeners only, not to event middleware.
   *
   * @experimental New in 1.x and may change in a minor release.
   */
  viewChanged: ViewChangedEvent;
  /**
   * This client being subscribed to a channel, by `subscribeChannel`,
   * `subscribeAllChannels` or the server. Only the voice protocol has
   * subscriptions: a ServerQuery client hears every channel, and its server
   * sends it nothing of the kind.
   */
  channelSubscribed: ChannelSubscribedEvent;
  /**
   * This client no longer being subscribed to a channel, by request or because
   * the server withdrew the subscription. Unsubscribing from a channel
   * the client is not subscribed to sends nothing.
   *
   * The server sends no `clientLeave` for the clients in the channel, and
   * reports nothing more about them: not their moves, nor their leaving the
   * server. The client forgets them (`view.clients` and the roster that
   * `invokerGroups` reads drop them) before this is delivered, and a client
   * that comes into view again is announced by a new `clientEnter`. Code that
   * follows the events alone must do the same.
   */
  channelUnsubscribed: ChannelUnsubscribedEvent;
  /**
   * A plugin command, from `sendPluginCommand`. The sender receives its own
   * command when it was sent to the channel or the server. A TeamSpeak 3 or 6
   * ServerQuery connection is sent none, so the ServerQuery client does not
   * offer it.
   */
  pluginCommand: PluginCommandEvent;
  /**
   * A client typing a private message to this client, which `sendChatComposing`
   * sends. Only the target receives it.
   */
  clientChatComposing: ClientChatComposingEvent;
  /**
   * A client closing its private chat with this client, which `closePrivateChat`
   * sends. Only a client the sender has messaged privately is told.
   */
  clientChatClosed: ClientChatClosedEvent;
}

/**
 * Who `sendWhisper` sends to: clients, channels, or both. The packet's direct
 * form carries the two lists together, so a single call may name both. Name at
 * least one target in total; `sendGroupWhisper` is the call for server groups,
 * channel groups and the other group targets.
 */
export interface WhisperTargets {
  /** The clients to whisper to: at most 32. */
  readonly clients?: readonly ClientID[] | undefined;
  /** The channels to whisper to: at most 255. */
  readonly channels?: readonly ChannelID[] | undefined;
}

/** The values of the table below, before freezing. */
const groupWhisperTypeValues = {
  /** The members of one server group; the target names the group. */
  ServerGroup: 0,
  /** The holders of one channel group; the target names the group. */
  ChannelGroup: 1,
  /** The clients that are channel commanders. Unmeasured: a test client was not one. */
  ChannelCommander: 2,
  /** Every client. */
  AllClients: 3,
} as const;
/**
 * Which clients a group whisper reaches (`GroupWhisperType` in the packet).
 * Server group, channel group and all clients were measured on TeamSpeak 3
 * and 6; channel commander was not.
 */
export const GroupWhisperType: typeof groupWhisperTypeValues =
  /* @__PURE__ */ Object.freeze(groupWhisperTypeValues);
/** A group whisper type. */
export type GroupWhisperType = (typeof GroupWhisperType)[keyof typeof GroupWhisperType];

/** The values of the table below, before freezing. */
const groupWhisperScopeValues = {
  /** Every channel. */
  AllChannels: 0,
  /** The channel the sender is in. */
  CurrentChannel: 1,
  /** The parent of the sender's channel. Unmeasured. */
  ParentChannel: 2,
  /** Every ancestor of the sender's channel. Unmeasured. */
  AllParentChannels: 3,
  /** The sender's channel and its subchannels. Unmeasured. */
  ChannelFamily: 4,
  /** The sender's ancestors, its channel and its subchannels. Unmeasured. */
  CompleteChannelFamily: 5,
  /** The subchannels of the sender's channel. Unmeasured. */
  Subchannels: 6,
} as const;
/**
 * Which channels a group whisper reaches (`GroupWhisperTarget` in the
 * packet). All channels and the current channel were measured on TeamSpeak 3
 * and 6; the others carry the packet's names and were not.
 */
export const GroupWhisperScope: typeof groupWhisperScopeValues =
  /* @__PURE__ */ Object.freeze(groupWhisperScopeValues);
/** A group whisper scope. */
export type GroupWhisperScope = (typeof GroupWhisperScope)[keyof typeof GroupWhisperScope];

/**
 * Who `sendGroupWhisper` sends to. The shape follows the type, so a server
 * group cannot be given a channel group's id and a type that takes no id
 * cannot be given one.
 */
export type GroupWhisperTarget =
  | {
      readonly type: typeof GroupWhisperType.ServerGroup;
      readonly scope: GroupWhisperScope;
      /** The server group whose members are whispered to. */
      readonly group: ServerGroupID;
    }
  | {
      readonly type: typeof GroupWhisperType.ChannelGroup;
      readonly scope: GroupWhisperScope;
      /** The channel group whose holders are whispered to. */
      readonly group: ChannelGroupID;
    }
  | {
      readonly type: typeof GroupWhisperType.ChannelCommander | typeof GroupWhisperType.AllClients;
      readonly scope: GroupWhisperScope;
    };

/** What `sendVoice`, `sendWhisper` and `sendGroupWhisper` can be told. Reserved: it has no fields yet. */
export interface VoiceOptions {}

/** The values of the table below, before freezing. */
const eventNameValues = {
  /** A text message to this client, its channel or the server. */
  TextMessage: "textMessage",
  /** A client coming into view, including every client already there on connecting. */
  ClientEnter: "clientEnter",
  /** A client going out of view. */
  ClientLeave: "clientLeave",
  /** A client changing channel. */
  ClientMoved: "clientMoved",
  /** A channel being created. */
  ChannelCreated: "channelCreated",
  /** A channel's properties being edited. */
  ChannelEdited: "channelEdited",
  /** A channel being moved or reordered. */
  ChannelMoved: "channelMoved",
  /** A channel being deleted. */
  ChannelDeleted: "channelDeleted",
  /** A channel's description changing; the text is not in it. */
  ChannelDescriptionChanged: "channelDescriptionChanged",
  /** A channel's password being set, changed or removed. */
  ChannelPasswordChanged: "channelPasswordChanged",
  /** The server's settings being edited. */
  ServerEdited: "serverEdited",
  /** A client's properties changing; carries only the changed ones. */
  ClientUpdated: "clientUpdated",
  /** A client added to a server group. */
  ClientServerGroupAdded: "clientServerGroupAdded",
  /** A client removed from a server group. */
  ClientServerGroupRemoved: "clientServerGroupRemoved",
  /** A client's channel group changing in a channel. */
  ClientChannelGroupChanged: "clientChannelGroupChanged",
  /** This client being subscribed to a channel. */
  ChannelSubscribed: "channelSubscribed",
  /** This client no longer being subscribed to a channel. */
  ChannelUnsubscribed: "channelUnsubscribed",
  /** A plugin command from a client. */
  PluginCommand: "pluginCommand",
  /** A client typing a private message to this client. */
  ClientChatComposing: "clientChatComposing",
  /** A client closing its private chat with this client. */
  ClientChatClosed: "clientChatClosed",
  /** The view being complete; see `ServerView`. */
  ViewReady: "viewReady",
  /** The view changing; see `ServerView`. */
  ViewChanged: "viewChanged",
  /** This client being poked. */
  Poked: "poked",
  /** Audio from another client. Only decoded when there is a listener; bypasses event middleware. */
  VoiceData: "voiceData",
  /**
   * Every notification the server sends, modelled or not, after any event it
   * produces; one with a typed event arrives here as well, not only there.
   */
  Notification: "notification",
  /** The handshake completing, on `connect()` and on every reconnection. */
  Connected: "connected",
  /** The connection ending, with its cause and whether a reconnection follows. */
  Disconnected: "disconnected",
  /** A kick from the server, which also ends the connection. */
  Kicked: "kicked",
} as const;
/**
 * The names of the events `Client.on()` takes, as constants. `on(EventName.TextMessage, ...)`
 * and `on("textMessage", ...)` are the same call, and both give the listener
 * the same payload type.
 */
export const EventName: typeof eventNameValues = /* @__PURE__ */ Object.freeze(eventNameValues);
/**
 * One of {@link EventName}, and so a key of {@link EventMap}. May gain members
 * in a minor release: a `switch` over it needs a default case.
 */
export type EventName = (typeof EventName)[keyof typeof EventName];

// Each direction fails to compile when `EventMap` and `EventName` drift: an
// event without a name, and a name that is not an event.
const eventNamesCoverEventMap: [Exclude<keyof EventMap, EventName>] extends [never] ? true : never =
  true;
const eventMapCoversEventNames: [Exclude<EventName, keyof EventMap>] extends [never]
  ? true
  : never = true;
void eventNamesCoverEventMap;
void eventMapCoversEventNames;

/**
 * The events that come from the server, and so pass through event middleware.
 * May gain members in a minor release: a `switch` over an event's name needs
 * a default case.
 */
export type ServerEventName =
  | "textMessage"
  | "clientEnter"
  | "clientLeave"
  | "clientMoved"
  | "channelCreated"
  | "channelEdited"
  | "channelMoved"
  | "channelDeleted"
  | "channelDescriptionChanged"
  | "channelPasswordChanged"
  | "serverEdited"
  | "clientUpdated"
  | "clientServerGroupAdded"
  | "clientServerGroupRemoved"
  | "clientChannelGroupChanged"
  | "channelSubscribed"
  | "channelUnsubscribed"
  | "pluginCommand"
  | "clientChatComposing"
  | "clientChatClosed"
  | "poked"
  | "notification";

/** A server event as event middleware sees it. */
export type ServerEvent = {
  [K in ServerEventName]: { readonly name: K; readonly payload: EventMap[K] };
}[ServerEventName];

// ---- Transport seam ---------------------------------------------------------

/**
 * The part of a UDP socket the client uses. A `node:dgram` socket is one; so
 * is anything else with these methods, such as a tunnel or a test double.
 *
 * Should a later release use more of a socket, the new members will be
 * optional here, so an implementation of this interface keeps compiling.
 */
export interface DatagramSocket {
  /** Fix the peer, then call `callback`; failure is reported as an `error` event. */
  connect(port: number, address: string, callback: () => void): void;
  /** Send one datagram to the peer. */
  send(data: Uint8Array, callback: (error: Error | null) => void): void;
  /** Close the socket; it then emits `close`. */
  close(): void;
  /** Listen for each datagram received. */
  on(event: "message", listener: (message: Uint8Array) => void): unknown;
  /** Listen for a failure, which ends the connection. */
  on(event: "error", listener: (error: Error) => void): unknown;
  /** Listen for the socket closing. */
  on(event: "close", listener: () => void): unknown;
  /** Listen for the next failure only, while connecting. */
  once(event: "error", listener: (error: Error) => void): unknown;
  /** Stop listening for failures. */
  off(event: "error", listener: (error: Error) => void): unknown;
  /**
   * The local end of the socket, for a trace to report. Optional: a socket that
   * cannot say is reported with an empty local address.
   */
  address?(): { readonly address: string; readonly port: number };
}

/** Creates the UDP socket the client talks through, for the given address family. */
export type SocketFactory = (family: 4 | 6) => DatagramSocket;

/**
 * Opens the connection a file transfer runs over, to `host:port`. A
 * `node:net` socket is one, as is the socket a SOCKS or HTTP proxy library
 * returns. It may still be connecting when returned: the transfer waits for
 * it.
 */
export type FileTransferSocketFactory = (host: string, port: number) => Duplex;

/** Wraps the delivery of server events; it may observe, alter or drop them. */
export type EventMiddleware = (next: (event: ServerEvent) => void) => (event: ServerEvent) => void;

// ---- Resolved address (from discovery) --------------------------------------

/** The values of the table below, before freezing. */
const resolveSourceValues = {
  /** A `_ts3._udp` SRV record of the host named the address. */
  SRV: "SRV",
  /**
   * A TSDNS server, found through a `_tsdns._tcp` SRV record of the host's
   * domain, named the address.
   */
  TSDNSSRV: "TSDNS-SRV",
  /** A TSDNS server on the host's domain, at its default port, named the address. */
  TSDNSDirect: "TSDNS-Direct",
  /**
   * The address as given: an IP address, a name nothing else answered for, or
   * any name once resolution ran out of time.
   */
  Direct: "Direct",
} as const;
/** How the built-in resolver found an address, as `ResolvedAddr` records it. */
export const ResolveSource: typeof resolveSourceValues =
  /* @__PURE__ */ Object.freeze(resolveSourceValues);
/**
 * One of {@link ResolveSource}. May gain members in a minor release: a
 * `switch` over it needs a default case.
 */
export type ResolveSource = (typeof ResolveSource)[keyof typeof ResolveSource];

/**
 * An address a server's name resolved to. Only `addr` is needed to connect;
 * the rest describes the answer.
 */
export interface ResolvedAddr {
  /** The endpoint, as `host:port`. */
  readonly addr: string;
  /**
   * How it was found. The built-in resolver sets one of `ResolveSource`; a
   * plain string, since an `AddrResolver` of your own may set any.
   */
  readonly source?: string | undefined;
  /** When the answer stops being valid; unset for no stated lifetime. */
  readonly expiry?: Date | undefined;
}

// ---- AddrResolver interface -------------------------------------------------

/**
 * Turns the address a client was given — a host, `host:port`, or a TeamSpeak
 * name — into endpoints to connect to. The default follows SRV records and
 * TSDNS, as the TeamSpeak application does.
 */
export interface AddrResolver {
  /**
   * The endpoints for `addr`, best first. An empty answer falls back to `addr`
   * itself. `signal` aborts when the connection attempt is given up, or once
   * resolution has taken 10 seconds, after which the client connects to
   * `addr` as given; a resolver that ignores it is abandoned all the same.
   */
  resolve(
    addr: string,
    options?: { readonly signal?: AbortSignal | undefined },
  ): Promise<readonly ResolvedAddr[]>;
}

// ---- ClientOptions ----------------------------------------------------------

/** How a `Client` connects, logs and behaves; every field is optional. */
export interface ClientOptions {
  /** Where the client logs. Silent unless set: a library has no business writing to the console. */
  readonly logger?: Logger | undefined;
  /**
   * Creates the UDP socket the client talks through, given the address family
   * the server's address resolved to.
   *
   * Supplying one lets an application route traffic through a proxy or tunnel,
   * or drive the client from something other than a real socket. It is the only
   * seam into the transport: without it the SDK always creates its own.
   */
  readonly socketFactory?: SocketFactory | undefined;
  /**
   * Reconnect after a dropped connection.
   *
   * Off by default: a silent reconnect makes an outage look like an ordinary
   * session. An explicit `disconnect()` never reconnects regardless.
   */
  readonly reconnect?: ReconnectOptions | undefined;
  /**
   * Hooks called at each milestone of every connection attempt, for timing,
   * metrics and progress. The object is copied when the client is made, so
   * changing it afterwards has no effect. See {@link ClientTrace} for the
   * rules a hook follows.
   */
  readonly trace?: ClientTrace | undefined;
  /**
   * Creates the TCP socket a file transfer runs over.
   *
   * Separate from `socketFactory` because file transfer dials its own
   * connection to a different port, on demand. Set both to route everything
   * through a proxy.
   */
  readonly fileTransferSocketFactory?: FileTransferSocketFactory | undefined;
  /**
   * Look a dot-less address up as a server nickname at named.myteamspeak.com,
   * as the TeamSpeak application does. Off by default, since it sends the name
   * to a third party; without it a dot-less name is resolved like any host.
   * Ignored with a custom `resolver`.
   */
  readonly nicknameLookup?: boolean | undefined;
  /** Replaces the SRV and TSDNS resolution `connect()` performs. */
  readonly resolver?: AddrResolver | undefined;
  /**
   * Wraps every typed command, outermost first; see `CommandMiddleware`. Raw
   * lines sent with `exec` and `execNoWait` do not pass through it. Fixed for
   * the client's life.
   */
  readonly commandMiddleware?: readonly CommandMiddleware[] | undefined;
  /**
   * Wraps every command line the client sends, outermost first; see
   * `LineMiddleware`. That is the typed commands once encoded, the raw lines
   * of `exec` and `execNoWait`, and the client's own: `setconnectioninfo` and
   * what streams, avatars and file transfers send. Not passed: the handshake's
   * own lines (`clientinitiv`, `clientek`, `clientinit`), which go out before
   * a session exists, and the `clientdisconnect` of `disconnect()`, which must
   * leave at once or the server keeps a ghost session (measured: error 521
   * for the next connection). Fixed for the client's life.
   *
   * The client never paces, resends or holds a command itself: a bot that
   * would trip the server's antiflood paces its commands here. A command's
   * `timeoutMs` includes the wait. See `docs/flood-control.md`.
   */
  readonly lineMiddleware?: readonly LineMiddleware[] | undefined;
  /** Wraps the delivery of every server event, outermost first. Fixed for the client's life. */
  readonly eventMiddleware?: readonly EventMiddleware[] | undefined;
  /**
   * The platform, version and signature `clientinit` sends. Default: a recent
   * Windows build. Pick another from `@honeybbq/teamspeak/versions`; a version
   * the server does not know, or a build below its minimum, is refused when
   * connecting. A bad value throws when the client is made.
   */
  readonly version?: ClientVersion | undefined;
  /** Server password sent during the initial `clientinit` handshake. */
  readonly serverPassword?: string | undefined;
  /** Default channel name to join during the initial `clientinit` handshake. */
  readonly defaultChannel?: string | undefined;
  /** Password for `defaultChannel`, sent during the initial `clientinit` handshake. */
  readonly defaultChannelPassword?: string | undefined;
  /**
   * A privilege key to use while joining, sent as `client_default_token` in
   * `clientinit`: the server adds the key's group when it accepts the join,
   * and the key is spent. Sent on the first successful connection only, so a
   * reconnection does not present a spent key again. Default: none.
   */
  readonly privilegeKey?: string | undefined;
  /**
   * Meta data to join with, sent as `client_meta_data` in `clientinit`: an
   * opaque string other clients see in their record of this one. It is sent
   * again on every reconnection; `updateClient({ metaData })` changes it
   * while connected. Default: none.
   */
  readonly metaData?: string | undefined;
}

/**
 * The keepalive round trip of a connection: the mean and the standard
 * deviation, in milliseconds, over its last 10 pongs.
 */
export interface RoundTripEstimate {
  /** The mean round trip, in milliseconds. */
  readonly meanMs: number;
  /** The standard deviation of the round trip, in milliseconds. */
  readonly deviationMs: number;
}

/**
 * What `Client.events` returns: an async iterator over one kind of event, with
 * a count of the events it dropped.
 */
export interface EventIterator<T> extends AsyncIterableIterator<T> {
  /**
   * How many events this iterator dropped because its buffer was full: only
   * `voiceData` is bounded, so it is 0 for every other event. It counts the
   * frames dropped for this iterator alone, since it was created; it never
   * goes down. A client that is too far behind to build the event at all
   * drops it before any iterator sees it, and that is logged, not counted here.
   */
  readonly dropped: number;
}
