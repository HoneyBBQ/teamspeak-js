/**
 * ServerQuery-only login management commands (`queryloginadd`,
 * `queryloginlist`, `querylogindel`).
 *
 * These commands exist only on the ServerQuery protocol: a voice client gets
 * error 2 (not implemented) for them and uses `setQueryLogin` from
 * `@honeybbq/teamspeak/client` instead.
 */

import {
  ErrorCode,
  NoDataError,
  ServerError,
  asClientDBID,
  asServerID,
  type ClientDBID,
  type CommandExecutor,
  type CommandOptions,
  type ParamValue,
  type ServerID,
} from "@honeybbq/teamspeak";

const MAX_UINT64 = (1n << 64n) - 1n;

function str(row: Record<string, string>, key: string): string {
  return row[key] ?? "";
}

function big(row: Record<string, string>, key: string): bigint {
  const raw = row[key];
  if (raw === undefined || !/^\d+$/.test(raw)) return 0n;
  const value = BigInt(raw);
  return value > MAX_UINT64 ? 0n : value;
}

function commandOptions(options: CommandOptions | undefined): CommandOptions | undefined {
  if (options === undefined) return undefined;
  return {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    ...(options.onSent === undefined ? {} : { onSent: options.onSent }),
  };
}

/**
 * A ServerQuery login, as `queryloginlist` reports it.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryLogin {
  /** The client the login belongs to (`cldbid`). */
  readonly databaseID: ClientDBID;
  /** The virtual server it belongs to (`sid`); 0 for a login of the instance. */
  readonly serverID: ServerID;
  /** The login name (`client_login_name`). */
  readonly name: string;
}

/**
 * A login as {@link addQueryLogin} creates it: the record, and its password.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryLoginCreated extends QueryLogin {
  /**
   * The generated password (`client_login_password`). A secret the server shows
   * only this once: store it where it is needed, and do not log it.
   */
  readonly password: string;
}

function parseQueryLogin(row: Record<string, string>): QueryLogin {
  return {
    databaseID: asClientDBID(big(row, "cldbid")),
    serverID: asServerID(big(row, "sid")),
    name: str(row, "client_login_name"),
  };
}

/**
 * Which logins {@link listQueryLogins} reports.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryLoginListOptions extends CommandOptions {
  /** Only names matching this pattern, which may hold the SQL wildcard `%` (`pattern`). */
  readonly pattern?: string | undefined;
  /** Skip this many logins (`start`). */
  readonly start?: number | undefined;
  /** Report at most this many logins (`duration`). */
  readonly limit?: number | undefined;
}

/**
 * ServerQuery logins of the selected virtual server, or of all of them when
 * none is selected. None is an empty list.
 *
 * ServerQuery only: a voice client gets error 2 (not implemented). Needs
 * `b_serverquery_login_list`.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export async function listQueryLogins(
  client: CommandExecutor,
  options: QueryLoginListOptions = {},
): Promise<QueryLogin[]> {
  const params: Array<readonly [string, ParamValue]> = [];
  if (options.pattern !== undefined && options.pattern !== null) {
    params.push(["pattern", options.pattern]);
  }
  if (options.start !== undefined && options.start !== null) {
    params.push(["start", options.start]);
  }
  if (options.limit !== undefined && options.limit !== null) {
    params.push(["duration", options.limit]);
  }
  try {
    const rows = await client.send(
      { command: "queryloginlist", params, passwords: [] },
      commandOptions(options),
    );
    return rows.map(parseQueryLogin);
  } catch (err) {
    if (err instanceof ServerError && err.code === ErrorCode.DatabaseEmptyResult) return [];
    throw err;
  }
}

/**
 * For which client {@link addQueryLogin} creates a login.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export interface QueryLoginAddOptions extends CommandOptions {
  /**
   * The client to enable the login for (`cldbid`; 0 is unset). With a virtual
   * server selected it is required, and names a client already in that
   * server's database: a login is attached to one. With none selected the
   * login is the instance's own, and the server makes the client. Left out
   * while a server is selected, the server refuses it with 1539.
   */
  readonly databaseID?: ClientDBID | undefined;
}

/**
 * Create a ServerQuery login, or enable one for an existing client; asking
 * again for the same client sets a new password.
 *
 * ServerQuery only: a voice client gets error 2 (not implemented). Needs
 * `b_serverquery_login_create`. Returns the login with its generated
 * password, a secret the server shows once: store it, and do not log it.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export async function addQueryLogin(
  client: CommandExecutor,
  name: string,
  options: QueryLoginAddOptions = {},
): Promise<QueryLoginCreated> {
  const params: Array<readonly [string, ParamValue]> = [["client_login_name", name]];
  if (
    options.databaseID !== undefined &&
    options.databaseID !== null &&
    options.databaseID !== 0n
  ) {
    params.push(["cldbid", options.databaseID]);
  }
  const rows = await client.send(
    { command: "queryloginadd", params, passwords: [] },
    commandOptions(options),
  );
  const row = rows[0];
  if (row === undefined || (row["client_login_password"] ?? "") === "") {
    throw new NoDataError("queryloginadd");
  }
  return { ...parseQueryLogin(row), password: str(row, "client_login_password") };
}

/**
 * Delete a client's ServerQuery login. The server refuses a client with none
 * with error 1538 (invalid parameter) and an unknown one with 512.
 *
 * ServerQuery only: a voice client gets error 2 (not implemented). Needs
 * `b_serverquery_login_delete`.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export async function deleteQueryLogin(
  client: CommandExecutor,
  databaseID: ClientDBID,
  options?: CommandOptions,
): Promise<void> {
  await client.send(
    { command: "querylogindel", params: [["cldbid", databaseID]], passwords: [] },
    commandOptions(options),
  );
}
