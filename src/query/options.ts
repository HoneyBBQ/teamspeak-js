import type {
  CommandMiddleware,
  LineMiddleware,
  Logger,
  ReconnectOptions,
  ServerID,
} from "@honeybbq/teamspeak";
import type { QueryTransportDescriptor } from "./transport.js";

/**
 * One category of notifications to register for: the `event` parameter of
 * `servernotifyregister`.
 *
 * `bans`: TeamSpeak 3 refuses it with 1539 (measured), which fails the
 * registration of every category after it, so name it last or only for a
 * server that accepts it. `tokenused`: both servers accept it (measured) and
 * then send `notifytokenused`, which carries a privilege key and has no typed
 * event, so it reaches `notification` only.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export const QueryEventCategory = {
  /** Server-wide events, such as clients joining and leaving. */
  Server: "server",
  /** Events of the channels, such as one being created or edited. */
  Channel: "channel",
  /** Text messages to the server. */
  TextServer: "textserver",
  /** Text messages to a channel. */
  TextChannel: "textchannel",
  /** Private text messages to this client. */
  TextPrivate: "textprivate",
  /** Ban list changes. */
  Bans: "bans",
  /** A privilege key being used. */
  TokenUsed: "tokenused",
} as const;
Object.freeze(QueryEventCategory);
/**
 * One of {@link QueryEventCategory}.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export type QueryEventCategory = (typeof QueryEventCategory)[keyof typeof QueryEventCategory];

/**
 * Which notification categories to register for: the categories to name,
 * one `servernotifyregister` each. Left unset, the client registers nothing
 * and lists no clients. This says nothing
 * about whether the transport can deliver notifications — a transport
 * declares that itself, see {@link QueryTransport.supportsNotifications} — so
 * asking for categories on one that cannot is an error rather than a silent
 * no-op.
 *
 * What each category delivers, as events of the client (measured on TeamSpeak 3
 * over raw TCP and TeamSpeak 6 over SSH, which agree):
 *
 * | Category                                | Events                                                                                                                                      |
 * | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
 * | `server`                                | `serverEdited`                                                                                                                              |
 * | `channel` (registered for every channel) | `channelCreated`, `channelEdited`, `channelMoved`, `channelDeleted`, `channelDescriptionChanged`, `channelPasswordChanged`, `clientEnter`, `clientLeave`, `clientMoved` |
 * | `textserver`, `textchannel`, `textprivate` | `textMessage`, for the server, the channel and private messages                                                                         |
 * | `tokenused`                             | none (`notification` only)                                                                                                                  |
 *
 * Leaving a category out leaves its events out: `{ categories: ["textprivate"] }`
 * delivers no channel event. The voice client's events about clients' updates,
 * group changes, subscriptions, plugin commands and typing are not sent to a
 * ServerQuery connection by either server, so this client does not offer them.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryEventsOption {
  /**
   * The categories to register for, at least one. Raw TCP on TeamSpeak 3 and
   * SSH on TeamSpeak 6 both accept `server`, `channel`, `textserver`,
   * `textchannel` and `textprivate`; `bans` is accepted by TeamSpeak 6 only.
   */
  readonly categories: readonly QueryEventCategory[];
}

/**
 * How a `QueryClient` connects, logs and behaves.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryClientOptions {
  /**
   * How to reach the server: pass {@link webQuery}, {@link tcpQuery},
   * {@link sshQuery}, or a custom {@link QueryTransportDescriptor}. Required:
   * a client cannot connect without one.
   */
  readonly transport: QueryTransportDescriptor;
  /**
   * The virtual server to select with `use`, by id or by voice port. Over
   * WebQuery the transport answers `use` itself, by addressing that server in
   * its requests. Unset leaves the instance selected on raw TCP, where the
   * server's own default applies.
   *
   * Without it the client connects with no server selected, which serves the
   * instance-level commands (`instanceinfo`, `serverlist`, `use`). The events
   * need a server, so they are registered by the first {@link QueryClient.use}.
   */
  readonly server?: { readonly id: ServerID | number } | { readonly port: number } | undefined;
  /** The query client's nickname on the server (`client_nickname` of `use`). */
  readonly nickname?: string | undefined;
  /**
   * Register for server notifications, by naming the categories:
   * `{ categories }`. Unset, the default, registers none and fetches no
   * roster. See {@link QueryEventsOption}.
   *
   * Registering for anything on a transport that cannot deliver notifications
   * throws a `TypeError`, synchronously at construction when the descriptor
   * reports `supportsNotifications: false` (such as {@link webQuery}) and when
   * connecting for a descriptor that leaves it unset.
   *
   * The client keeps a roster of who is on the server, to fill the fields a
   * notification leaves out, such as a sender's groups: a snapshot taken on
   * connecting (`clientlist -uid -groups -away -voice`), kept up to date by the
   * enter, leave and move notifications. A ServerQuery connection is not sent
   * `clientupdated`, so a client's groups, away flag and mute state are as of
   * the listing, or of the moment it entered view, and do not follow later
   * changes.
   */
  readonly events?: QueryEventsOption | undefined;
  /**
   * Reconnect after a dropped connection. Off by default, as for the voice
   * client, and a deliberate `disconnect()` never reconnects. The retry
   * decision is {@link defaultQueryShouldRetry}.
   */
  readonly reconnect?: ReconnectOptions | undefined;
  /**
   * Wraps every typed command, outermost first; see `CommandMiddleware`. Raw
   * lines sent with `exec` do not pass through it. Fixed for the client's life.
   */
  readonly commandMiddleware?: readonly CommandMiddleware[] | undefined;
  /**
   * Wraps every command line the client sends, outermost first; see
   * `LineMiddleware`. That is the typed commands once encoded, the raw lines
   * of `exec`, and the client's own: `login`, `use`, `version`, `whoami`,
   * `servernotifyregister` and `clientlist` while connecting. The `quit` that
   * `disconnect()` says does not pass: it must leave at once, or the server
   * keeps the session. Fixed for the client's life.
   *
   * The client sends one command at a time, so a middleware that waits holds
   * every command behind it, in order. A command's `timeoutMs` counts from
   * its turn and includes the wait. This is the place to pace commands against
   * the server's flood limit; the client itself never paces, resends or keeps
   * an idle session open. See `docs/flood-control.md`.
   */
  readonly lineMiddleware?: readonly LineMiddleware[] | undefined;
  /** Where the client logs. Silent unless set. */
  readonly logger?: Logger | undefined;
}

const CATEGORIES: ReadonlySet<string> = new Set([
  "server",
  "channel",
  "textserver",
  "textchannel",
  "textprivate",
  "bans",
  "tokenused",
]);

/** Options with their defaults filled and their fields copied. */
export interface ResolvedQueryOptions {
  readonly transport: QueryTransportDescriptor;
  readonly server: { readonly id: ServerID | number } | { readonly port: number } | undefined;
  readonly nickname: string | undefined;
  /** The categories the caller asked to register for; empty when `events` is unset. */
  readonly eventCategories: readonly QueryEventCategory[];
  /**
   * Whether the descriptor declares notification support before opening:
   * `false` for `webQuery`, `true` for `tcpQuery`/`sshQuery`, or `undefined`
   * when only the opened transport can report it.
   */
  readonly notificationsSupported: boolean | undefined;
  /**
   * Whether the caller named `events` at all, whatever its value. On a
   * transport that cannot deliver notifications, naming it is the mistake to
   * report; leaving it unset is not.
   */
  readonly eventsRequested: boolean;
  readonly reconnect: ReconnectOptions | undefined;
  readonly commandMiddleware: readonly CommandMiddleware[] | undefined;
  readonly lineMiddleware: readonly LineMiddleware[] | undefined;
  readonly logger: Logger | undefined;
}

function nonEmpty(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${name} is a non-empty string`);
  }
  return value;
}

function validateTransportDescriptor(transport: unknown): QueryTransportDescriptor {
  if (typeof transport !== "object" || transport === null) {
    throw new TypeError(
      "transport is a QueryTransportDescriptor with an open() method (such as tcpQuery(), sshQuery() or webQuery())",
    );
  }
  const descriptor = transport as Record<string, unknown>;
  if (typeof descriptor["open"] !== "function") {
    throw new TypeError(
      "transport is a QueryTransportDescriptor with an open() method (such as tcpQuery(), sshQuery() or webQuery())",
    );
  }
  const supportsNotifications = descriptor["supportsNotifications"];
  if (supportsNotifications !== undefined && typeof supportsNotifications !== "boolean") {
    throw new TypeError("transport.supportsNotifications is a boolean");
  }
  const remoteHost = descriptor["remoteHost"];
  if (remoteHost !== undefined && typeof remoteHost !== "string") {
    throw new TypeError("transport.remoteHost is a string");
  }
  const onSessionOpen = descriptor["onSessionOpen"];
  if (onSessionOpen !== undefined && typeof onSessionOpen !== "function") {
    throw new TypeError("transport.onSessionOpen is a function");
  }
  return transport as QueryTransportDescriptor;
}

/**
 * The categories to register for. These are a wish, not a capability: whether
 * the transport can deliver a notification is its own to report, and a request
 * on one that cannot is the caller's mistake, reported by
 * {@link assertEventsSupported}.
 */
function eventCategories(events: QueryEventsOption | undefined): readonly QueryEventCategory[] {
  if (events === undefined) return [];
  if (typeof events !== "object" || events === null) {
    throw new TypeError("events is { categories }");
  }
  const categories: unknown = events.categories;
  if (!Array.isArray(categories)) throw new TypeError("events.categories is an array");
  if (categories.length === 0) {
    throw new TypeError("events.categories names at least one category; leave events out for none");
  }
  for (const category of categories) {
    if (typeof category !== "string" || !CATEGORIES.has(category)) {
      throw new TypeError(`events.categories has an unknown category ${JSON.stringify(category)}`);
    }
  }
  return [...categories] as readonly QueryEventCategory[];
}

/**
 * Refuse a request to register on a transport that cannot deliver what it
 * would register for.
 *
 * WebQuery refuses `servernotifyregister` with 5120, and a listener that can
 * never run is worse than an error: the caller would be left believing the
 * server had nothing to say. Naming `events` at all is the mistake: it says the
 * caller expects notifications.
 */
export function assertEventsSupported(resolved: ResolvedQueryOptions): void {
  if (resolved.notificationsSupported !== false || !resolved.eventsRequested) return;
  throw new TypeError("this transport delivers no notifications, so `events` cannot be set");
}

/**
 * Check the options and fill in the defaults, once, when the client is made:
 * an option that cannot be one is a bug in the caller's code, and is worth
 * hearing about before a connection is attempted.
 */
export function normalizeQueryOptions(options: QueryClientOptions): ResolvedQueryOptions {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options is an object");
  }
  // Plain JavaScript can still pass the old top-level `login`; dropping it
  // quietly would leave the caller unauthenticated and believing otherwise.
  if ((options as { login?: unknown }).login !== undefined) {
    throw new TypeError("login is no longer a client option: pass it to tcpQuery({ ..., login })");
  }
  const transport = validateTransportDescriptor(options.transport);
  const server = options.server;
  if (server !== undefined) {
    if (typeof server !== "object" || server === null) {
      throw new TypeError("server is { id } or { port }");
    }
    const byID = "id" in server;
    const raw = byID ? server.id : server.port;
    const value = typeof raw === "bigint" ? Number(raw) : raw;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new RangeError(`server.${byID ? "id" : "port"} is a non-negative integer`);
    }
    // A port names a virtual server's voice port, which is 1 to 65535; an id
    // is a server's own number, which starts at 1 and has no ceiling here.
    if (!byID && (value < 1 || value > 65535)) {
      throw new RangeError("server.port is an integer from 1 to 65535");
    }
  }
  const nickname = options.nickname;
  if (nickname !== undefined) nonEmpty(nickname, "nickname");
  const commandMiddleware = options.commandMiddleware;
  if (commandMiddleware !== undefined && !Array.isArray(commandMiddleware)) {
    throw new TypeError("commandMiddleware is an array");
  }
  const lineMiddleware = options.lineMiddleware;
  if (lineMiddleware !== undefined && !Array.isArray(lineMiddleware)) {
    throw new TypeError("lineMiddleware is an array");
  }
  const resolved: ResolvedQueryOptions = {
    transport,
    server: server === undefined ? undefined : { ...server },
    nickname,
    eventCategories: eventCategories(options.events),
    notificationsSupported: transport.supportsNotifications,
    eventsRequested: options.events !== undefined,
    reconnect: options.reconnect,
    commandMiddleware,
    lineMiddleware,
    logger: options.logger,
  };
  assertEventsSupported(resolved);
  return resolved;
}
