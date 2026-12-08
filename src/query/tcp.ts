import { noteConnectFailure } from "./reconnect.js";
import { StreamTransport } from "./stream.js";
import type { QueryStream } from "./stream.js";
import { combineSignals, normalizeRemoteHost } from "./transport.js";
import type { QueryTransportDescriptor } from "./transport.js";
// Wave 3: switch to "#tcp-connect"
import { defaultTcpConnect } from "./node-tcp-connect.js";

/**
 * Opens the byte stream a raw ServerQuery connection runs over.
 *
 * Returns a {@link QueryStream} rather than a concrete Node socket or stream
 * class: keeping the connector runtime-neutral lets non-Node environments, TLS
 * terminators, SOCKS proxies and test doubles supply any stream with those
 * methods, and keeps `node:*` types out of published declarations.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export type TcpConnector = (host: string, port: number) => QueryStream | Promise<QueryStream>;

/**
 * Where a raw ServerQuery listens.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface TcpOptions {
  /** The server's host. */
  readonly host: string;
  /** The raw query port; 10011 by default. */
  readonly port?: number | undefined;
  /** Abandons the connection attempt. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Opens the connection. On Node.js, `net.createConnection` by default; on
   * runtimes without `node:net`, pass a custom connector or use {@link webQuery}.
   *
   * The seam into the transport: supplying one lets an application route the
   * session through a TLS terminator or a SOCKS proxy, or drive it from
   * something that is not a socket at all.
   */
  readonly connect?: TcpConnector | undefined;
}

/**
 * How {@link tcpQuery} reaches and logs in to a raw ServerQuery endpoint.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface TcpQueryOptions extends TcpOptions {
  /**
   * The query account to log in as, sent as a `login` command once the
   * connection is open, and again on every reconnect. Left out, the session
   * starts unauthenticated.
   */
  readonly login?: { readonly name: string; readonly password: string } | undefined;
}

interface ValidatedTcpOptions {
  readonly host: string;
  readonly port: number;
  readonly connect: TcpConnector | undefined;
  readonly signal: AbortSignal | undefined;
  readonly login: { readonly name: string; readonly password: string } | undefined;
}

function validateTcpOptions(options: TcpQueryOptions): ValidatedTcpOptions {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options is an object");
  }
  const raw = options as unknown as Record<string, unknown>;
  const host = raw["host"];
  if (typeof host !== "string" || host === "") {
    throw new TypeError("host is a non-empty string");
  }
  const rawPort = raw["port"];
  let port = 10011;
  if (rawPort !== undefined) {
    if (
      typeof rawPort !== "number" ||
      !Number.isInteger(rawPort) ||
      rawPort < 1 ||
      rawPort > 65535
    ) {
      throw new RangeError("port is an integer port from 1 to 65535");
    }
    port = rawPort;
  }
  const connect = raw["connect"];
  if (connect !== undefined && typeof connect !== "function") {
    throw new TypeError("connect is a function");
  }
  const loginRaw = raw["login"];
  let login: { readonly name: string; readonly password: string } | undefined;
  if (loginRaw !== undefined) {
    if (typeof loginRaw !== "object" || loginRaw === null) {
      throw new TypeError("login is { name, password }");
    }
    const { name, password } = loginRaw as Record<string, unknown>;
    if (typeof name !== "string" || name === "") {
      throw new TypeError("login.name is a non-empty string");
    }
    if (typeof password !== "string") {
      throw new TypeError("login.password is a string");
    }
    login = { name, password };
  }
  return {
    host,
    port,
    connect: connect as TcpConnector | undefined,
    signal: options.signal,
    login,
  };
}

/**
 * Open a raw ServerQuery connection (`node:net` on Node.js, port 10011 by
 * default).
 *
 * Resolves once the stream is connected; the server's banner is read and
 * dropped by the transport.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export async function connectTcp(options: TcpOptions): Promise<StreamTransport> {
  const { host, port = 10011, signal, connect = defaultTcpConnect } = options;
  signal?.throwIfAborted();
  const stream = await connect(host, port);
  await opened(stream, signal);
  return new StreamTransport(stream, undefined, { transport: "tcp", address: `${host}:${port}` });
}

/**
 * Build a {@link QueryTransportDescriptor} for raw ServerQuery over TCP
 * (TeamSpeak 3, port 10011 by default; TeamSpeak 6 dropped raw TCP).
 *
 * Supports server notifications (`supportsNotifications: true`), exposes the
 * normalized bare peer host via `remoteHost`, and replays `login` on every
 * connection and reconnection when `login` is configured.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export function tcpQuery(options: TcpQueryOptions): QueryTransportDescriptor {
  const validated = validateTcpOptions(options);
  const { host, port, connect, signal: fixedSignal, login } = validated;
  return {
    supportsNotifications: true,
    remoteHost: normalizeRemoteHost(host),
    open: (openOptions) =>
      connectTcp({
        host,
        port,
        connect,
        signal: combineSignals(fixedSignal, openOptions?.signal),
      }),
    ...(login === undefined
      ? {}
      : {
          onSessionOpen: async (client, signal) => {
            await client.login(login.name, login.password, { signal }).catch((error: unknown) => {
              noteConnectFailure("login", error);
              throw error;
            });
          },
        }),
  };
}

/**
 * Optional socket-style lifecycle hooks on a {@link QueryStream} that is still
 * establishing its connection (such as a `node:net` socket).
 */
interface ConnectableStream extends QueryStream {
  readonly connecting?: boolean;
  once?(event: "connect", listener: () => void): unknown;
  once?(event: "error", listener: (error: Error) => void): unknown;
  off?(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * Wait until the stream is connected, if it is not already.
 *
 * A stream a caller handed back may be open, still opening, or a test double
 * that is neither — `connecting` says which, and a stream without it counts as
 * open, since nothing else could report the moment it becomes usable.
 */
function opened(stream: QueryStream, signal: AbortSignal | undefined): Promise<void> {
  const connectable = stream as ConnectableStream;
  if (connectable.connecting !== true || connectable.once === undefined) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const failed = (error: Error): void => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    };
    const onAbort = (): void => {
      if (stream.destroy !== undefined) stream.destroy();
      else stream.end();
      failed(signal!.reason as Error);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    connectable.once!("error", failed);
    connectable.once!("connect", () => {
      connectable.off?.("error", failed);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}
