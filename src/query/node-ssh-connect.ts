import { readFile } from "node:fs/promises";
import {
  GuestAccessError,
  MissingDependencyError,
  QueryAuthError,
  SshHostKeyError,
} from "./errors.js";
import { KnownHosts, fingerprintOf, keyTypeOf } from "./knownhosts.js";
import { StreamTransport } from "./stream.js";
import type {
  DefaultSshConnectParams,
  DefaultSshOpener,
  HostKeyDecision,
  SshClient,
  SshHostKeyVerifier,
} from "./ssh.js";

/**
 * `ssh2`, or a `MissingDependencyError` naming it. Loaded on demand: it is an
 * optional peer dependency, so importing it at the top of this module would
 * make it a requirement of the whole entry point — including the TCP and
 * WebQuery transports, which need nothing but Node.
 */
async function loadSsh2(): Promise<{
  Client: new () => SshClient & { setNoDelay?: (noDelay?: boolean) => unknown };
}> {
  try {
    return await import("ssh2");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "ERR_MODULE_NOT_FOUND"
    ) {
      throw new MissingDependencyError();
    }
    throw error;
  }
}

/**
 * The check the options chose, ready to run: the caller's own, one over the
 * `known_hosts` file read now, or the one that accepts anything.
 *
 * A file that cannot be read or parsed is a failure to verify, and ends the
 * connection as a refused key does.
 */
async function verifierFor(
  policy: Exclude<HostKeyDecision, { readonly kind: "connection" }>,
  host: string,
  port: number,
): Promise<SshHostKeyVerifier> {
  if (policy.kind === "verifier") return policy.verify;
  if (policy.kind !== "knownHosts") return () => {};

  let hosts: KnownHosts;
  try {
    hosts = KnownHosts.parse(await readFile(policy.path, "utf8"), policy.path);
  } catch (error) {
    throw new SshHostKeyError(
      host,
      port,
      `the host key of ${host}:${port} cannot be checked: ${(error as Error).message}`,
      { cause: error },
    );
  }
  return (key) => hosts.verify(key);
}

/**
 * Run the check on the key ssh2 found, returning why it was refused, or
 * `undefined` for a key it accepted.
 *
 * Everything that is not a plain return counts as a refusal: a throw, naturally,
 * but also an answer. A check that returns `false` was written in ssh2's
 * convention and means no; one that returns `true` means yes in that
 * convention, and a promise means whatever it later settles to. None of those
 * is the contract, and acting on a guess at which was meant is how a refused key
 * gets through, so each fails closed and says what to write instead.
 */
function decide(
  verify: SshHostKeyVerifier,
  host: string,
  port: number,
  blob: Uint8Array,
): Error | undefined {
  try {
    const key = new Uint8Array(blob);
    const answer: unknown = verify({
      host,
      port,
      keyType: keyTypeOf(key),
      key,
      fingerprint: fingerprintOf(key),
    });
    if (answer === undefined) return undefined;
    // A rejection nobody awaits would otherwise surface as an unhandled one.
    if (typeof (answer as { then?: unknown }).then === "function") {
      void Promise.resolve(answer).catch(() => {});
    }
    return new TypeError(
      "the hostKey check returned a value; it has to return nothing to accept the key and throw to refuse it, and be synchronous",
    );
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * Default SSH connection opener for Node.js: loads `known_hosts` via
 * `node:fs/promises` + `node:crypto`, dynamically imports `ssh2`, verifies the
 * host key before sending credentials, normalizes guest authentication failures
 * into {@link GuestAccessError}, and opens the ServerQuery shell stream.
 */
export const openDefaultSshConnection: DefaultSshOpener = async (
  params: DefaultSshConnectParams,
): Promise<StreamTransport> => {
  const { host, port, login, decision, signal } = params;
  signal?.throwIfAborted();
  const verify = await verifierFor(decision, host, port);
  const { Client } = await loadSsh2();
  const ssh = new Client();
  signal?.throwIfAborted();

  // What the caller's check said, so that the failure ssh2 reports for a
  // refused key can be told from any other and carry the reason.
  let refusal: Error | undefined;

  return new Promise((resolve, reject) => {
    let settled = false;
    const failed = (error: Error): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    };
    const onAbort = (): void => {
      ssh.end();
      failed(signal!.reason as Error);
    };
    const onAuthError = (error: Error): void => {
      if (refusal !== undefined) {
        failed(
          new SshHostKeyError(
            host,
            port,
            `the SSH host key of ${host}:${port} was not accepted, so no login was sent: ${refusal.message}`,
            { cause: refusal },
          ),
        );
        return;
      }
      // ssh2 reports a refused credential through `level`, which its types do
      // not name; a wrong password is the one that leaves the client unable to
      // authenticate rather than unable to reach the server.
      const level = (error as { level?: unknown }).level;
      if (level === "client-authentication") {
        const authError = new QueryAuthError(
          login.username,
          `SSH authentication failed for ${login.username}`,
          { cause: error },
        );
        failed(login.guest ? new GuestAccessError(authError) : authError);
        return;
      }
      failed(error);
    };
    const openShell = (): void => {
      ssh.shell(false, (error, channel) => {
        if (error) {
          ssh.end();
          failed(error);
          return;
        }
        ssh.off("error", onAuthError);
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        // `ssh2` reports a failure after the handshake on the connection, and the
        // stream closes with it.
        ssh.on("error", (failure) => channel.emit("error", failure));
        channel.once("close", () => ssh.end());
        resolve(
          new StreamTransport(channel, () => ssh.end(), {
            transport: "ssh",
            address: `${login.username}@${host}:${port}`,
          }),
        );
      });
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    ssh.once("error", onAuthError);
    ssh.once("ready", openShell);
    ssh.connect({
      host,
      port,
      username: login.username,
      // Left out for a guest, so ssh2 offers no password at all.
      ...(login.password === undefined ? {} : { password: login.password }),
      readyTimeout: 10_000,
      hostVerifier: (blob) => {
        const outcome = decide(verify, host, port, blob);
        if (outcome !== undefined) refusal = outcome;
        return outcome === undefined;
      },
    });
    // ServerQuery lines are small request/reply pairs; disabling Nagle avoids
    // Linux's 40ms delayed-ACK stall during the SSH handshake and each command.
    ssh.setNoDelay?.(true);
  });
};
