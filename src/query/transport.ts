import type { QueryClient } from "./client.js";

/**
 * What a connection reports about itself, enough for a metrics exporter to
 * publish without reaching into the client.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryTransportStats {
  /** When the current connection was opened; undefined when there is none. */
  readonly connectedAt: Date | undefined;
  /** The kind of connection; undefined when there is none, or for a transport that does not say. */
  readonly transport: "tcp" | "ssh" | "web" | undefined;
  /**
   * Where it points: `host:port` for raw TCP, `user@host:port` for SSH, the
   * base URL for WebQuery. Never a password or an api key; "" when there is
   * no connection.
   */
  readonly address: string;
  /**
   * What the line protocol has written, line terminators included; for
   * WebQuery, the request bodies. It is what the transport sent, not what the
   * socket did: headers and retries are not counted.
   */
  readonly bytesSent: number;
  /**
   * What the server has sent, banner included: the bytes read from the stream
   * for raw TCP and SSH, the response bodies for WebQuery.
   */
  readonly bytesReceived: number;
}

/**
 * The connection a ServerQuery client talks over.
 *
 * ServerQuery is a line protocol on three transports: raw TCP (10011), SSH
 * (10022) and an HTTP WebQuery (10080) that frames each command as a request.
 * WebQuery and SSH are served by TeamSpeak 3 (3.12 and 3.3 or later) as well as
 * TeamSpeak 6. The client depends on this interface only, so each transport is
 * a separate piece, and a test or a proxy can supply its own.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryTransport {
  /**
   * Whether this connection can receive notifications at all.
   *
   * Raw TCP and SSH can: the server pushes `notify…` lines down the same
   * connection whenever it likes. WebQuery cannot — it has no session for the
   * server to push to, and refuses `servernotifyregister` with 5120 — so it
   * reports false.
   *
   * A custom transport declares its own truth here rather than leaving the
   * caller to guess: a client uses it to decide whether to register for
   * notifications at all, and whether a listener for a server event can ever
   * run.
   */
  readonly supportsNotifications: boolean;
  /**
   * Send one command line; the transport adds the line terminator.
   *
   * `signal` aborts when the command has stopped waiting for its answer, by
   * timeout, cancel or close. A transport whose `send` carries the whole round
   * trip, as WebQuery's does, ends the request and rejects; a stream has
   * nothing to take back once the line is written, and ignores it. A transport
   * that ignores it must not deliver the answer to the next command either.
   */
  send(line: string, options?: { readonly signal?: AbortSignal }): Promise<void>;
  /**
   * Called with each line the server sends, without its terminator, in the
   * order received.
   */
  onLine: ((line: string) => void) | null;
  /** Called once when the connection ends, with the cause unless it was `close()`. */
  onClose: ((error: Error | undefined) => void) | null;
  /** End the connection. */
  close(): Promise<void>;
  /**
   * What the connection reports about itself, for `QueryClient.stats`. A
   * transport that does not keep counts leaves it out.
   */
  stats?(): QueryTransportStats;
}

/**
 * Describes how a {@link QueryClient} opens and initializes a ServerQuery
 * connection on each attempt (initial connect and reconnects).
 *
 * Built-in factories — {@link webQuery}, {@link tcpQuery}, and {@link sshQuery}
 * — return descriptors so that {@link QueryClient} stays decoupled from any
 * concrete transport implementation or runtime I/O module. Callers can also
 * implement this interface directly for custom tunnels, proxies, or test
 * doubles.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryTransportDescriptor {
  /**
   * Open a fresh transport for one connection attempt.
   *
   * `options.signal` aborts when the attempt is cancelled or times out.
   */
  open(options?: { readonly signal?: AbortSignal | undefined }): Promise<QueryTransport>;
  /**
   * Whether the transport can receive pushed server notifications, when known
   * before opening: `false` for {@link webQuery}, `true` for {@link tcpQuery}
   * and {@link sshQuery}, or `undefined` when only the opened
   * {@link QueryTransport} can report it.
   *
   * Declaring `false` lets {@link QueryClient} fail synchronously at
   * construction when `events` are requested.
   */
  readonly supportsNotifications?: boolean | undefined;
  /**
   * Bare peer host without port or IPv6 brackets (for example `"127.0.0.1"` or
   * `"::1"`), exposed on {@link QueryClient.remoteHost} while connected so
   * classic file transfers can dial the server's transfer port. Always
   * `undefined` for {@link webQuery}.
   */
  readonly remoteHost?: string | undefined;
  /**
   * Session initialization hook run after the transport opens and before
   * virtual server selection (`use`). {@link tcpQuery} uses this to replay
   * `login` on every connection and reconnection.
   */
  onSessionOpen?(client: QueryClient, signal?: AbortSignal): Promise<void>;
}

/**
 * Normalize a host string into a bare peer host without port or IPv6 brackets:
 * `"[::1]"` and `"[::1]:10011"` become `"::1"`, `"127.0.0.1:10011"` becomes
 * `"127.0.0.1"`, and empty or undefined becomes `undefined`.
 */
export function normalizeRemoteHost(host: string | undefined): string | undefined {
  if (host === undefined || host === "") return undefined;
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end > 1) return host.slice(1, end);
  }
  const colon = host.indexOf(":");
  if (colon > 0 && colon === host.lastIndexOf(":") && /^\d+$/.test(host.slice(colon + 1))) {
    return host.slice(0, colon);
  }
  return host;
}

/** Combine two optional abort signals into one, returning whichever is set. */
export function combineSignals(
  first: AbortSignal | undefined,
  second: AbortSignal | undefined,
): AbortSignal | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return AbortSignal.any([first, second]);
}
