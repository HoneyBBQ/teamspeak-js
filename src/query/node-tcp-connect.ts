import { createConnection } from "node:net";
import type { QueryStream } from "./stream.js";
import type { TcpConnector } from "./tcp.js";

/**
 * Default TCP connector for Node.js: opens a `node:net` socket with TCP_NODELAY
 * enabled so ServerQuery lines are sent without waiting to coalesce.
 */
export const defaultTcpConnect: TcpConnector = (host: string, port: number): QueryStream => {
  const socket = createConnection({ host, port });
  // Whole lines are sent, and a query's answers are small: no waiting to
  // coalesce.
  socket.setNoDelay(true);
  return socket;
};
