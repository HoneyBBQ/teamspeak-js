/**
 * Shared fixture environment, connection helpers, event/polling primitives,
 * and `LiveSession` lifecycle management for `test/seam/live/` suites.
 *
 * Every live suite reads its `TEAMSPEAK_*` environment variables and opens
 * voice or ServerQuery connections through this module so transport detection
 * (`KINDS`), SSH host-key probing, retries, and `view.whenReady()` stay
 * consistent across the entire integration matrix.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import {
  GroupType,
  addPrivilegeKey,
  deleteChannel,
  listChannels,
  listClients,
  listServerGroups,
  type ChannelID,
  type ClientDBID,
  type CommandExecutor,
} from "@honeybbq/teamspeak";
import {
  Client,
  generateIdentitySync,
  type ClientOptions,
  type EventMap,
  type Identity,
} from "@honeybbq/teamspeak/client";
import {
  QueryClient,
  connectSsh,
  sshQuery,
  tcpQuery,
  webQuery,
  type QueryClientOptions,
  type QueryEventCategory,
  type QueryEventMap,
  type SshHostKey,
} from "@honeybbq/teamspeak/query";

export const VOICE_ADDR: string | undefined = process.env["TEAMSPEAK_ADDR"];
export const NO_VOICE: boolean = VOICE_ADDR === undefined;
export const DEFAULT_CHANNEL: string = process.env["TEAMSPEAK_DEFAULT_CHANNEL"] ?? "";
export const DEFAULT_CHANNEL_PASSWORD: string =
  process.env["TEAMSPEAK_DEFAULT_CHANNEL_PASSWORD"] ?? "";
export const SERVER_PASSWORD: string = process.env["TEAMSPEAK_SERVER_PASSWORD"] ?? "";
export const SERVER_HAS_PASSWORD: boolean = process.env["TEAMSPEAK_SERVER_HAS_PASSWORD"] === "1";
export const PASSWORD_CHANNEL: string = process.env["TEAMSPEAK_PASSWORD_CHANNEL"] ?? "";
export const PASSWORD_CHANNEL_PASSWORD: string =
  process.env["TEAMSPEAK_PASSWORD_CHANNEL_PASSWORD"] ?? "";
export const SERVER_FAMILY: string = process.env["TEAMSPEAK_QUERY_FAMILY"] ?? "";

export const QUERY_KIND: string | undefined = process.env["TEAMSPEAK_QUERY_KIND"];
export const QUERY_HOST: string = process.env["TEAMSPEAK_QUERY_HOST"] ?? "";
export const QUERY_PORT: number = Number(process.env["TEAMSPEAK_QUERY_PORT"] ?? "10011");
export const QUERY_URL: string = process.env["TEAMSPEAK_QUERY_URL"] ?? "";
export const QUERY_API_KEY: string = process.env["TEAMSPEAK_QUERY_API_KEY"] ?? "";
export const LOGIN_NAME: string = process.env["TEAMSPEAK_QUERY_LOGIN_NAME"] ?? "";
export const LOGIN_PASSWORD: string = process.env["TEAMSPEAK_QUERY_LOGIN_PASSWORD"] ?? "";
export const HAS_ADMIN_QUERY: boolean = QUERY_KIND === "tcp" || QUERY_KIND === "web";

export const SSH_PORT: number = Number(process.env["TEAMSPEAK_QUERY_SSH_PORT"] ?? "0");
export const SSH_HOST: string =
  process.env["TEAMSPEAK_QUERY_SSH_HOST"] ?? (QUERY_HOST || "127.0.0.1");
export const SSH_USER: string = process.env["TEAMSPEAK_QUERY_SSH_USER"] ?? "";
export const SSH_PASSWORD: string = process.env["TEAMSPEAK_QUERY_SSH_PASSWORD"] ?? "";
export const SSH_KNOWN_HOSTS: string = process.env["TEAMSPEAK_QUERY_SSH_KNOWN_HOSTS"] ?? "";
/** True where the server accepts guest ServerQuery logins (TS6 beta13+, not TS3). */
export const QUERY_GUEST: boolean = process.env["TEAMSPEAK_QUERY_GUEST"] === "1";

export type Kind = "tcp" | "web" | "ssh";

/** The transports this run can use, from what the fixture provisioned. */
export const KINDS: readonly Kind[] = [
  ...(QUERY_KIND === "tcp" || QUERY_HOST !== "" ? (["tcp"] as const) : []),
  ...(QUERY_KIND === "web" || (QUERY_URL !== "" && QUERY_API_KEY !== "") ? (["web"] as const) : []),
  ...(SSH_PORT > 0 ? (["ssh"] as const) : []),
];

/** True when no server was provisioned: the suites skip rather than fail. */
export const SKIP: boolean = VOICE_ADDR === undefined || KINDS.length === 0;

/**
 * Whether the run may stop and delete virtual servers and edit the instance:
 * only against a server that is thrown away afterwards, such as the one a CI
 * job starts.
 */
export const DESTRUCTIVE: boolean = process.env["TEAMSPEAK_QUERY_DESTRUCTIVE"] === "1";

/** Whether the run may stop the server process, which ends every test after it. */
export const STOP_INSTANCE: boolean = process.env["TEAMSPEAK_QUERY_STOP_INSTANCE"] === "1";

export const CONNECT_TIMEOUT_MS: number = 15_000;
export const EVENT_TIMEOUT_MS: number = 10_000;
const CONNECT_ATTEMPTS = 3;
const RETRY_DELAY_MS = 2_000;

/**
 * Time to let a TeamSpeak 3 server finish closing an SSH query session, as
 * `test/seam/live/query/integration.test.ts` explains.
 */
const SSH_TEARDOWN_MS = 50;

/** Register the pause after each test that an SSH run needs. Call it once per file. */
export function pauseAfterSshTests(): void {
  afterEach(async () => {
    if (KINDS.includes("ssh")) await sleep(SSH_TEARDOWN_MS);
  });
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Poll `condition` until true or `timeoutMs` expires, returning whether it held. */
export async function pollUntil(
  condition: () => boolean,
  timeoutMs: number = 5_000,
  intervalMs: number = 15,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await sleep(intervalMs);
  }
  return true;
}

/** Poll `condition` until true; reject with a message naming `label` if `timeoutMs` expires. */
export async function eventually(
  label: string,
  condition: () => boolean,
  timeoutMs: number = EVENT_TIMEOUT_MS,
  intervalMs: number = 20,
): Promise<void> {
  if (!(await pollUntil(condition, timeoutMs, intervalMs))) {
    throw new Error(`timed out waiting for ${label}`);
  }
}

/** Reject rather than hang when something expected never arrives. */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = EVENT_TIMEOUT_MS,
  message: string = "it did not arrive in time",
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve with the first `name` event on `source` accepted by `match`; reject after `timeoutMs`. */
export function nextEvent<K extends keyof EventMap>(
  source: Client,
  name: K,
  match?: (payload: EventMap[K]) => boolean,
  timeoutMs?: number,
): Promise<EventMap[K]>;
export function nextEvent<K extends keyof QueryEventMap>(
  source: QueryClient,
  name: K,
  match?: (payload: QueryEventMap[K]) => boolean,
  timeoutMs?: number,
): Promise<QueryEventMap[K]>;
export function nextEvent<K extends keyof QueryEventMap>(
  source: Client | QueryClient,
  name: K,
  match?: (payload: QueryEventMap[K]) => boolean,
  timeoutMs?: number,
): Promise<QueryEventMap[K]>;
export function nextEvent<K extends string, P>(
  source: { on(name: K, listener: (payload: P) => void): () => void },
  name: K,
  match?: (payload: P) => boolean,
  timeoutMs?: number,
): Promise<P>;
export function nextEvent(
  source: { on(name: never, listener: never): () => void },
  name: string,
  match: (payload: never) => boolean = () => true,
  timeoutMs: number = 8_000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let off: (() => void) | undefined;
    const matches = match as (payload: unknown) => boolean;
    const cleanup = (): void => {
      clearTimeout(timer);
      timer = undefined;
      off?.();
      off = undefined;
    };
    off = source.on(
      name as never,
      ((payload: unknown) => {
        if (settled || !matches(payload)) return;
        settled = true;
        cleanup();
        resolve(payload);
      }) as never,
    );
    if (settled) {
      cleanup();
      return;
    }
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`no ${name} event arrived`));
    }, timeoutMs);
  });
}

/** A name no earlier run used, for what a test creates on the shared server. */
export function stamp(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** What a client that follows the server registers for: the categories raw TCP and SSH both accept. */
export const EVENTS: { readonly categories: readonly QueryEventCategory[] } = {
  categories: ["server", "channel", "textserver", "textchannel", "textprivate"],
};

/** Format one `known_hosts` entry for the provisioned SSH ServerQuery endpoint. */
export function knownHostsLine(key: Pick<SshHostKey, "keyType" | "key">): string {
  return `[${SSH_HOST}]:${SSH_PORT} ${key.keyType} ${Buffer.from(key.key).toString("base64")}\n`;
}

let cachedSshKey: Promise<SshHostKey> | undefined;

/**
 * Ask the SSH server for its key once per process; the check runs before the
 * login, so a refusing probe sends no credentials.
 */
export function probeSshKey(): Promise<SshHostKey> {
  cachedSshKey ??= (async () => {
    let presented: SshHostKey | undefined;
    await connectSsh({
      host: SSH_HOST,
      port: SSH_PORT,
      username: SSH_USER,
      password: SSH_PASSWORD,
      hostKey: (key) => {
        presented = key;
        throw new Error("recorded, and not trusted yet");
      },
    }).catch(() => {});
    if (presented === undefined) {
      throw new Error(`the server at ${SSH_HOST}:${SSH_PORT} sent no key`);
    }
    return presented;
  })();
  return cachedSshKey;
}

/**
 * Return `TEAMSPEAK_QUERY_SSH_KNOWN_HOSTS` when configured, or probe the server's
 * host key and write a temporary `known_hosts` file inside `scratchDir`.
 */
export async function ensureKnownHosts(scratchDir: string): Promise<string> {
  if (SSH_KNOWN_HOSTS !== "") return SSH_KNOWN_HOSTS;
  const key = await probeSshKey();
  const path = join(scratchDir, "known_hosts");
  writeFileSync(path, knownHostsLine(key));
  return path;
}

/** The options for one transport kind; `knownHosts` is the file SSH verifies against. */
export function optionsFor(
  kind: Kind,
  knownHosts: string,
  nickname: string = "ts-js-live",
  events: { readonly categories: readonly QueryEventCategory[] } | false = EVENTS,
): QueryClientOptions {
  const withEvents = events === false ? {} : { events };
  switch (kind) {
    case "tcp":
      return {
        transport: tcpQuery({
          host: QUERY_HOST || "127.0.0.1",
          port: QUERY_PORT,
          login: { name: LOGIN_NAME, password: LOGIN_PASSWORD },
        }),
        server: { id: 1 },
        nickname,
        ...withEvents,
      };
    case "web":
      return {
        transport: webQuery({ url: QUERY_URL, apiKey: QUERY_API_KEY }),
        server: { id: 1 },
      };
    case "ssh":
      return {
        transport: sshQuery({
          host: SSH_HOST,
          port: SSH_PORT,
          username: SSH_USER,
          password: SSH_PASSWORD,
          knownHosts,
        }),
        server: { id: 1 },
        nickname,
        ...withEvents,
      };
    default:
      throw new TypeError(`unknown query transport ${String(kind)}`);
  }
}

/** Options for the fixture's primary administrator query transport (`web` on TS6, `tcp` on TS3). */
export function adminQueryOptions(nickname: string = "ts-js-admin"): QueryClientOptions {
  if (QUERY_KIND === "web") {
    return {
      transport: webQuery({ url: QUERY_URL, apiKey: QUERY_API_KEY }),
      server: { id: 1 },
    };
  }
  return {
    transport: tcpQuery({
      host: QUERY_HOST || "127.0.0.1",
      port: QUERY_PORT,
      login: { name: LOGIN_NAME, password: LOGIN_PASSWORD },
    }),
    server: { id: 1 },
    nickname,
  };
}

/** Connect a `QueryClient`, retrying when transient flood/startup refusals occur. */
export async function connectWithRetries(client: QueryClient): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect({ signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      return;
    } catch (error) {
      if (attempt === CONNECT_ATTEMPTS) throw error;
      console.warn(`query connect attempt ${attempt} of ${CONNECT_ATTEMPTS}: ${String(error)}`);
      await sleep(RETRY_DELAY_MS);
    }
  }
}

/** Open and connect an administrator `QueryClient` over the fixture's primary transport. */
export async function openAdminQuery(nickname: string = "ts-js-admin"): Promise<QueryClient> {
  const client = new QueryClient(adminQueryOptions(nickname));
  await connectWithRetries(client);
  return client;
}

/** Mint a privilege key for the first regular server group matching `groupName`. */
export async function makePrivilegeKeyForGroup(
  admin: CommandExecutor,
  groupName: RegExp,
  description: string,
): Promise<string> {
  const group = (await listServerGroups(admin)).find(
    (g) => g.type === GroupType.Regular && groupName.test(g.name),
  );
  if (group === undefined) {
    throw new Error(`no server group matches ${String(groupName)}`);
  }
  return addPrivilegeKey(admin, { serverGroupID: group.id, description });
}

export interface ConnectVoiceOptions extends Partial<ClientOptions> {
  readonly addr?: string;
  readonly identity?: Identity;
  readonly admin?: CommandExecutor;
  readonly groupName?: RegExp;
  /** Wait for `client.view.whenReady()` after connecting (default: true). */
  readonly waitForView?: boolean;
  /** Runs on the constructed `Client` before `connect()` (e.g. to attach event listeners). */
  readonly setup?: (client: Client) => void;
}

/**
 * Connect a live voice client with retries and `view.whenReady()` readiness.
 * Optionally mints a privilege key for `groupName` via `admin`.
 */
export async function connectVoice(
  nickname: string,
  options: ConnectVoiceOptions = {},
): Promise<Client> {
  const {
    addr = VOICE_ADDR!,
    identity = generateIdentitySync(8),
    admin,
    groupName,
    waitForView = true,
    setup,
    ...clientOpts
  } = options;

  let privilegeKey = clientOpts.privilegeKey ?? "";
  if (privilegeKey === "" && admin !== undefined && groupName !== undefined) {
    privilegeKey = await makePrivilegeKeyForGroup(admin, groupName, nickname);
  }

  const client = new Client(identity, addr, nickname, {
    serverPassword: SERVER_PASSWORD,
    defaultChannel: DEFAULT_CHANNEL,
    ...clientOpts,
    privilegeKey,
  });
  setup?.(client);

  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect({ signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      break;
    } catch (error) {
      if (attempt === CONNECT_ATTEMPTS) throw error;
      await sleep(RETRY_DELAY_MS);
    }
  }
  if (waitForView) {
    await client.view.whenReady({ signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
  }
  return client;
}

/**
 * One connected client per transport, and what the suite that made them has
 * to tidy up. Creates its scratch directory lazily on `open()` so skipped
 * suites never touch the filesystem.
 */
export class LiveSession {
  readonly clients: Map<Kind, QueryClient> = new Map<Kind, QueryClient>();
  #scratch: string | undefined;
  #knownHosts = "";
  readonly #voices: Client[] = [];

  /** The file the SSH transport verifies against: the key the server presents, recorded first. */
  get knownHosts(): string {
    return this.#knownHosts;
  }

  #scratchDir(): string {
    this.#scratch ??= mkdtempSync(join(tmpdir(), "query-live-"));
    return this.#scratch;
  }

  /** Probe the SSH host key once, then connect one client per transport, or per `kinds` when given. */
  async open(
    kinds: readonly Kind[] = KINDS,
    events: { readonly categories: readonly QueryEventCategory[] } | false = EVENTS,
  ): Promise<void> {
    if (kinds.includes("ssh")) {
      this.#knownHosts = await ensureKnownHosts(this.#scratchDir());
    }
    for (const kind of kinds) {
      const client = new QueryClient(optionsFor(kind, this.#knownHosts, "ts-js-live", events));
      await connectWithRetries(client);
      this.clients.set(kind, client);
    }
  }

  /** Ensure SSH `known_hosts` is resolved (when SSH is provisioned) without opening all transports. */
  async ensureKnownHosts(): Promise<string> {
    if (this.#knownHosts === "" && SSH_PORT > 0) {
      this.#knownHosts = await ensureKnownHosts(this.#scratchDir());
    }
    return this.#knownHosts;
  }

  /** A fresh client of one kind, which the caller disconnects. */
  async connectNew(
    kind: Kind,
    nickname: string,
    selectServer: boolean = true,
    events: { readonly categories: readonly QueryEventCategory[] } | false = EVENTS,
  ): Promise<QueryClient> {
    if (kind === "ssh") await this.ensureKnownHosts();
    const options = optionsFor(kind, this.#knownHosts, nickname, events);
    const client = new QueryClient(
      selectServer || kind !== "web" ? options : { ...options, server: undefined },
    );
    await connectWithRetries(client);
    return client;
  }

  /**
   * A voice client on a throwaway identity, disconnected by {@link close}.
   * With a `groupName` it joins holding that server group, through a privilege
   * key the `admin` executor makes for it, so it may run admin commands too.
   */
  async voice(
    nickname: string,
    options: { admin?: CommandExecutor; groupName?: RegExp; channel?: string } = {},
  ): Promise<Client> {
    const client = await connectVoice(nickname, {
      ...(options.admin === undefined ? {} : { admin: options.admin }),
      ...(options.groupName === undefined ? {} : { groupName: options.groupName }),
      defaultChannel: options.channel ?? DEFAULT_CHANNEL,
    });
    this.#voices.push(client);
    return client;
  }

  /** Remove channels a test made, whichever transport is at hand. */
  async deleteChannels(ids: Iterable<ChannelID>): Promise<void> {
    const admin = this.first();
    for (const id of ids) await deleteChannel(admin, id, { force: true }).catch(() => {});
  }

  /** The channel with this name, or undefined. */
  async channelNamed(name: string): Promise<ChannelID | undefined> {
    return (await listChannels(this.first())).find((c) => c.name === name)?.id;
  }

  /**
   * The database id of the client with this nickname. A voice client is not
   * always on the list the moment its connect returns, so this looks for up
   * to ten seconds.
   */
  async databaseIDOf(nickname: string): Promise<ClientDBID> {
    return vi.waitFor(
      async () => {
        const found = (await listClients(this.first())).find((c) => c.nickname === nickname);
        if (found?.databaseID === undefined) {
          throw new Error(`no client named ${nickname} on the list`);
        }
        return found.databaseID;
      },
      { timeout: EVENT_TIMEOUT_MS, interval: 250 },
    );
  }

  /** The first transport's client. */
  first(): QueryClient {
    return [...this.clients.values()][0]!;
  }

  async close(): Promise<void> {
    for (const voice of this.#voices.splice(0)) await voice.disconnect().catch(() => {});
    for (const client of this.clients.values()) await client.disconnect().catch(() => {});
    this.clients.clear();
    if (this.#scratch !== undefined) {
      rmSync(this.#scratch, { recursive: true, force: true });
      this.#scratch = undefined;
    }
  }
}
