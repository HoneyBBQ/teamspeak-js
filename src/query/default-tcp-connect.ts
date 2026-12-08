import { TeamspeakError } from "@honeybbq/teamspeak";
import type { QueryStream } from "./stream.js";
import type { TcpConnector } from "./tcp.js";

/**
 * Default TCP connector stub for non-Node runtimes: throws a clear
 * {@link TeamspeakError} directing callers to supply a custom `connect`
 * callback or use `webQuery()`.
 */
export const defaultTcpConnect: TcpConnector = (): QueryStream => {
  throw new TeamspeakError(
    "default raw TCP ServerQuery requires Node.js (node:net); pass a custom `connect` function to tcpQuery() or connectTcp(), or use webQuery()",
  );
};
