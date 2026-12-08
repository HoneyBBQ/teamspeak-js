import { TeamspeakError } from "@honeybbq/teamspeak";
import type { StreamTransport } from "./stream.js";
import type { DefaultSshOpener } from "./ssh.js";

/**
 * Default SSH connection opener stub for non-Node runtimes: throws a clear
 * {@link TeamspeakError} directing callers to supply a pre-connected
 * `connection` or use `webQuery()`.
 */
export const openDefaultSshConnection: DefaultSshOpener = async (): Promise<StreamTransport> => {
  throw new TeamspeakError(
    'default SSH ServerQuery requires Node.js and the optional "ssh2" dependency; supply a pre-connected `connection` to sshQuery() or connectSsh(), or use webQuery()',
  );
};
