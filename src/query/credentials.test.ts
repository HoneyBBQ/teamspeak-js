import { describe, expect, it } from "vitest";
import {
  ErrorCode,
  NoDataError,
  ServerError,
  asClientDBID,
  asServerID,
  type CommandExecutor,
  type CommandOptions,
  type CommandRequest,
} from "@honeybbq/teamspeak";
import { encodeRequest } from "../core/internal.js";
import { addQueryLogin, deleteQueryLogin, listQueryLogins } from "./index.js";

function recording(...replies: Array<Array<Record<string, string>>>): {
  client: CommandExecutor;
  sent: string[];
  seenOptions: Array<CommandOptions | undefined>;
} {
  const sent: string[] = [];
  const seenOptions: Array<CommandOptions | undefined> = [];
  let i = 0;
  const client: CommandExecutor = {
    async send(request: CommandRequest, options?: CommandOptions) {
      sent.push(encodeRequest(request, (p) => p));
      seenOptions.push(options);
      return replies[i++] ?? [];
    },
  };
  return { client, sent, seenOptions };
}

const cldbid = asClientDBID(8n);

describe("ServerQuery logins (@honeybbq/teamspeak/query)", () => {
  it("sends each command with its wire parameters", async () => {
    const { client, sent } = recording(
      [{ cldbid: "8", sid: "1", client_login_name: "zzq", client_login_password: "RD8cJLBS" }],
      [{ cldbid: "9", sid: "0", client_login_name: "g", client_login_password: "FK0OzstB" }],
      [{ cldbid: "10", sid: "0", client_login_name: "zero", client_login_password: "secret" }],
      [],
      [],
    );
    await addQueryLogin(client, "zzq", { databaseID: cldbid });
    await addQueryLogin(client, "g");
    await addQueryLogin(client, "zero", { databaseID: asClientDBID(0n) });
    await listQueryLogins(client, { pattern: "zz%", start: 0, limit: 1 });
    await deleteQueryLogin(client, cldbid);

    expect(sent).toEqual([
      "queryloginadd client_login_name=zzq cldbid=8",
      "queryloginadd client_login_name=g",
      "queryloginadd client_login_name=zero",
      "queryloginlist pattern=zz% start=0 duration=1",
      "querylogindel cldbid=8",
    ]);
  });

  it("strips command-specific option keys before forwarding CommandOptions", async () => {
    const { client, seenOptions } = recording(
      [{ cldbid: "8", sid: "1", client_login_name: "zzq", client_login_password: "pw" }],
      [],
    );
    const controller = new AbortController();
    await addQueryLogin(client, "zzq", {
      databaseID: cldbid,
      signal: controller.signal,
      timeoutMs: 1_500,
    });
    await listQueryLogins(client, {
      pattern: "zz%",
      start: 2,
      limit: 5,
      timeoutMs: 2_000,
    });

    expect(seenOptions[0]).toEqual({ signal: controller.signal, timeoutMs: 1_500 });
    expect(seenOptions[1]).toEqual({ signal: undefined, timeoutMs: 2_000 });
  });

  it("returns the created login and generated password", async () => {
    const { client } = recording([
      { cldbid: "8", sid: "1", client_login_name: "zzq", client_login_password: "RD8cJLBS" },
    ]);
    const login = await addQueryLogin(client, "zzq", { databaseID: cldbid });
    expect(login).toEqual({
      databaseID: cldbid,
      serverID: asServerID(1n),
      name: "zzq",
      password: "RD8cJLBS",
    });
  });

  it("throws NoDataError when queryloginadd returns no row or no password", async () => {
    const empty = recording([]);
    await expect(addQueryLogin(empty.client, "zzq")).rejects.toBeInstanceOf(NoDataError);

    const noPassword = recording([{ cldbid: "8", sid: "1", client_login_name: "zzq" }]);
    await expect(addQueryLogin(noPassword.client, "zzq")).rejects.toBeInstanceOf(NoDataError);
  });

  it("reads a list, the instance's logins having server 0", async () => {
    const { client } = recording([
      { cldbid: "1", sid: "0", client_login_name: "serveradmin" },
      { cldbid: "25", sid: "1", client_login_name: "max" },
    ]);
    expect(await listQueryLogins(client)).toEqual([
      { databaseID: asClientDBID(1n), serverID: asServerID(0n), name: "serveradmin" },
      { databaseID: asClientDBID(25n), serverID: asServerID(1n), name: "max" },
    ]);
  });

  it("turns error 1281 (database empty result set) into an empty list and rethrows others", async () => {
    const empty: CommandExecutor = {
      async send() {
        throw new ServerError(ErrorCode.DatabaseEmptyResult, "database empty result set");
      },
    };
    expect(await listQueryLogins(empty)).toEqual([]);

    const denied: CommandExecutor = {
      async send() {
        throw new ServerError(ErrorCode.PermissionsClientInsufficient, "insufficient permissions");
      },
    };
    await expect(listQueryLogins(denied)).rejects.toMatchObject({
      code: ErrorCode.PermissionsClientInsufficient,
    });
  });

  it("tolerates missing or out-of-range numeric fields in server rows", async () => {
    const { client } = recording([
      { cldbid: "not-a-number", sid: "99999999999999999999999999999", client_login_name: "" },
    ]);
    expect(await listQueryLogins(client)).toEqual([
      { databaseID: asClientDBID(0n), serverID: asServerID(0n), name: "" },
    ]);
  });
});
