/**
 * A TeamSpeak ServerQuery client.
 *
 * ServerQuery is the administrative interface to a TeamSpeak server: the voice
 * protocol's commands, plus the ones only an administrator can run. This entry
 * runs the same typed commands as `@honeybbq/teamspeak`, over raw TCP (10011,
 * TeamSpeak 3, via {@link tcpQuery}), SSH (10022, via {@link sshQuery}) or
 * WebQuery, the HTTP interface of TeamSpeak 3 (3.12 and later) and TeamSpeak 6
 * (10080, via {@link webQuery}).
 *
 * Only what belongs to ServerQuery is exported here. The typed commands, ids
 * and errors every client shares come from `@honeybbq/teamspeak`.
 *
 * SSH checks the server's host key before it sends the login, and has no
 * default for how: one of `knownHosts`, `hostKey` or `insecureIgnoreHostKey`
 * has to be given, because the query login is a credential and a client that
 * accepts any key hands it to whatever answers the port.
 *
 * @experimental This entry point is new and may change in a minor release: the
 * `QueryClient` API, its transport descriptors and its event map are all still
 * settling. Pin a version and read the changelog if you depend on it.
 *
 * @module @honeybbq/teamspeak/query
 */

export { QueryClient, QueryEventCategory, QueryEventName } from "./client.js";
export type { QueryClientOptions, QueryEventMap, QueryEventsOption } from "./client.js";

export type { QueryTransport, QueryTransportDescriptor, QueryTransportStats } from "./transport.js";

// Reconnection: the ServerQuery client's default retry decision.
export { defaultQueryShouldRetry } from "./reconnect.js";

// ServerQuery-only login commands.
export { addQueryLogin, deleteQueryLogin, listQueryLogins } from "./credentials.js";
export type {
  QueryLogin,
  QueryLoginAddOptions,
  QueryLoginCreated,
  QueryLoginListOptions,
} from "./credentials.js";

// Errors unique to ServerQuery.
export {
  GuestAccessError,
  LineTooLongError,
  MissingDependencyError,
  QueryAuthError,
  SshHostKeyError,
} from "./errors.js";

// Transport descriptors and low-level transports.
export { StreamTransport } from "./stream.js";
export type { QueryStream } from "./stream.js";
export { connectTcp, tcpQuery } from "./tcp.js";
export type { TcpConnector, TcpOptions, TcpQueryOptions } from "./tcp.js";
export { connectSsh, sshQuery } from "./ssh.js";
export type {
  SshChannel,
  SshClient,
  SshConnectOptions,
  SshConnection,
  SshDialOptions,
  SshDialTarget,
  SshGuestTarget,
  SshHostKey,
  SshHostKeyCallbackPolicy,
  SshHostKeyPolicy,
  SshHostKeyVerifier,
  SshInsecureHostKeyPolicy,
  SshKnownHostsPolicy,
  SshOptions,
  SshSuppliedConnectionOptions,
} from "./ssh.js";
export { WebQueryHttpError, WebQueryTransport, webQuery } from "./web.js";
export type { WebCredentials, WebQueryOptions } from "./web.js";
