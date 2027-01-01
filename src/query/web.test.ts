import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ErrorCode,
  Reason,
  ServerError,
  addChannelPermissions,
  asChannelID,
  asClientID,
  banClients,
  kickClients,
  listBans,
  listChannels,
  permissionByName,
} from "@honeybbq/teamspeak";
import { QueryClient } from "./client.js";
import { GuestAccessError } from "./errors.js";
import { WebQueryHttpError, WebQueryTransport, webQuery } from "./web.js";
import type { QueryTransport } from "./transport.js";

afterEach(() => {
  vi.useRealTimers();
});

/**
 * A client over a WebQuery transport, connected: this is how the built-in
 * `web` transport kind is reached, since the client builds its transport from
 * the options rather than being handed one.
 *
 * `setup` is how many requests connecting makes, which are then dropped from
 * `calls` so that a test sees its own.
 */
async function webClient(transport: WebQueryTransport, calls: Call[]): Promise<QueryClient> {
  const client = new QueryClient({
    transport: { open: async (): Promise<QueryTransport> => transport },
  });
  await client.connect();
  calls.length = 0;
  return client;
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fetch that records requests and answers each with the next reply. */
function fakeFetch(replies: Array<{ status?: number; json?: unknown; text?: string }>) {
  const calls: Call[] = [];
  let answeredWhoami = false;
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string),
    });
    // `version` and `whoami` are asked for on every connection, so the setup's
    // are answered from here rather than from the queue each test fills. A
    // later `whoami` is the test's own.
    const setupWhoami = url.endsWith("/whoami") && !answeredWhoami;
    if (setupWhoami) answeredWhoami = true;
    const reply = url.endsWith("/version")
      ? versionOK
      : setupWhoami
        ? whoamiOK
        : (replies.shift() ?? {});
    const status = reply.status ?? 200;
    return new Response(reply.text ?? JSON.stringify(reply.json), { status });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const ok = (body: unknown[] = []) => ({ json: { body, status: { code: 0, message: "ok" } } });

/** The answer to `version`, which the setup asks for on every connection. */
const versionOK: { status?: number; json?: unknown; text?: string } = {
  json: {
    body: [{ version: "3.13.8", build: "1", platform: "Linux" }],
    status: { code: 0, message: "ok" },
  },
};

/** The answer to `whoami`, which the setup asks for on every connection. */
const whoamiOK: { status?: number; json?: unknown; text?: string } = {
  json: { body: [{ client_id: "1" }], status: { code: 0, message: "ok" } },
};

describe("WebQueryTransport", () => {
  it("posts the command with its parameters as JSON and the api key", async () => {
    const { calls, fetchFn } = fakeFetch([ok([{ cid: "1", channel_name: "Lobby", pid: "0" }])]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h:10080/", apiKey: "KEY", serverID: 1, fetch: fetchFn }),
      calls,
    );

    const channels = await listChannels(client);

    expect(channels.map((c) => c.name)).toEqual(["Lobby"]);
    expect(calls[0]?.url).toBe("http://h:10080/1/channellist");
    expect(calls[0]?.headers["x-api-key"]).toBe("KEY");
    expect(calls[0]?.body).toEqual({
      "-topic": "",
      "-flags": "",
      "-voice": "",
      "-limits": "",
      "-icon": "",
      "-secondsempty": "",
      "-banners": "",
    });
  });

  it("sends no api key for a guest, and refuses a missing one otherwise", async () => {
    const { calls, fetchFn } = fakeFetch([ok([{ cid: "1", channel_name: "Lobby", pid: "0" }])]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", guest: true, serverID: 1, fetch: fetchFn }),
      calls,
    );

    await listChannels(client);

    expect(calls[0]?.headers).not.toHaveProperty("x-api-key");
    const missing = (options: object): WebQueryTransport =>
      new WebQueryTransport({ url: "http://h", ...options } as never);
    expect(() => missing({})).toThrow("guest");
    expect(() => missing({ apiKey: "" })).toThrow("guest");
    expect(() => missing({ apiKey: "K", guest: true })).toThrow(TypeError);
  });

  it("sends the rows of a list as an array", async () => {
    const { calls, fetchFn } = fakeFetch([ok()]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", serverID: 1, fetch: fetchFn }),
      calls,
    );
    await client.exec("ftdeletefile cid=1 cpw= name=/a|name=/b");
    expect(calls[0]?.body).toEqual([
      { cid: "1", cpw: "", name: "/a" },
      { cid: "1", cpw: "", name: "/b" },
    ]);
  });

  // Measured on TeamSpeak 3 and 6: WebQuery takes an array with one object per
  // row, and reads `-continueonerror` from the first object.
  it("sends a batch as an array of rows, the shared parameters and the switch in each", async () => {
    const { calls, fetchFn } = fakeFetch([ok(), ok(), ok([{ banid: "4" }, { banid: "5" }])]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", serverID: 1, fetch: fetchFn }),
      calls,
    );
    await kickClients(client, [asClientID(5), asClientID(6)], Reason.KickChannel, {
      continueOnError: true,
    });
    await addChannelPermissions(client, asChannelID(2n), [
      { permission: permissionByName("i_a"), value: 1 },
      { permission: permissionByName("i_b"), value: 2 },
    ]);
    expect(await banClients(client, [asClientID(5), asClientID(6)])).toEqual([4n, 5n]);
    expect(calls.map((call) => call.url.replace("http://h/1", ""))).toEqual([
      "/clientkick",
      "/channeladdperm",
      "/banclient",
    ]);
    expect(calls[0]?.body).toEqual([
      { "-continueonerror": "", reasonid: "4", clid: "5" },
      { "-continueonerror": "", reasonid: "4", clid: "6" },
    ]);
    expect(calls[1]?.body).toEqual([
      { cid: "2", permsid: "i_a", permvalue: "1" },
      { cid: "2", permsid: "i_b", permvalue: "2" },
    ]);
  });

  it("answers a refusal with the server's error, as a raw connection would", async () => {
    const { calls, fetchFn } = fakeFetch([
      { status: 400, json: { status: { code: 768, message: "invalid channelID" } } },
    ]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", serverID: 1, fetch: fetchFn }),
      calls,
    );
    const answered = client.exec("channelinfo cid=9");
    await expect(answered).rejects.toBeInstanceOf(ServerError);
    await expect(answered).rejects.toMatchObject({ code: ErrorCode.ChannelInvalidID });
  });

  it("reads 1281 as an empty list", async () => {
    const { calls, fetchFn } = fakeFetch([
      { json: { status: { code: 1281, message: "database empty result set" } } },
    ]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", serverID: 1, fetch: fetchFn }),
      calls,
    );
    expect(await listBans(client)).toEqual([]);
  });

  it("keeps the extra message of an error", async () => {
    const { calls, fetchFn } = fakeFetch([
      {
        status: 400,
        json: {
          status: { code: 1538, message: "invalid parameter", extra_message: "unknown command" },
        },
      },
    ]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", fetch: fetchFn }),
      calls,
    );
    await expect(client.exec("nosuch")).rejects.toMatchObject({
      code: 1538,
      extraMessage: "unknown command",
    });
  });

  it("names the permission an answer says it lacked, and no id", async () => {
    const { calls, fetchFn } = fakeFetch([
      {
        status: 200,
        json: {
          status: {
            code: 2568,
            failed_permission: "b_serverinstance_info_view",
            message: "insufficient client permissions",
          },
        },
      },
    ]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", guest: true, fetch: fetchFn }),
      calls,
    );
    const refused = await client.exec("hostinfo").catch((failure: unknown) => failure);
    expect(refused).toBeInstanceOf(ServerError);
    expect(refused).toMatchObject({
      code: 2568,
      failedPermission: "b_serverinstance_info_view",
      failedPermissionID: undefined,
    });
  });

  it("leaves failedPermission unset when the answer names none", async () => {
    const { calls, fetchFn } = fakeFetch([
      { status: 400, json: { status: { code: 1538, message: "invalid parameter" } } },
    ]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", guest: true, fetch: fetchFn }),
      calls,
    );
    await expect(client.exec("nosuch")).rejects.toMatchObject({
      code: 1538,
      failedPermission: undefined,
    });
  });

  it("treats an HTTP failure with no TeamSpeak code as a transport error", async () => {
    const { calls, fetchFn } = fakeFetch([{ status: 401, text: "unauthorized" }]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "bad", fetch: fetchFn }),
      calls,
    );
    const answered = client.exec("whoami");
    await expect(answered).rejects.toBeInstanceOf(WebQueryHttpError);
    await expect(answered).rejects.not.toBeInstanceOf(ServerError);
    await expect(answered).rejects.toMatchObject({ status: 401 });
  });

  it("keeps working after a transport error", async () => {
    const { calls, fetchFn } = fakeFetch([{ status: 502, text: "bad gateway" }, ok([{ a: "1" }])]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", fetch: fetchFn }),
      calls,
    );
    await expect(client.exec("whoami")).rejects.toBeInstanceOf(WebQueryHttpError);
    expect(await client.exec("whoami")).toEqual([{ a: "1" }]);
  });

  it("answers use itself, and addresses what it names", async () => {
    const { calls, fetchFn } = fakeFetch([ok(), ok(), ok()]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", fetch: fetchFn }),
      calls,
    );
    await client.exec("version");
    await client.use({ id: 2 });
    await client.exec("serverinfo");
    await client.use({ port: 9987 });
    await client.exec("serverinfo");
    expect(calls.map((c) => c.url)).toEqual([
      "http://h/version",
      "http://h/2/serverinfo",
      "http://h/byport/9987/serverinfo",
    ]);
  });

  it("rejects a use that names no server", async () => {
    const { calls, fetchFn } = fakeFetch([]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", fetch: fetchFn }),
      calls,
    );
    await expect(client.exec("use")).rejects.toBeInstanceOf(ServerError);
  });

  it("escapes values it turns back into rows", async () => {
    const { calls, fetchFn } = fakeFetch([ok([{ name: "a b|c", n: 5 }])]);
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", fetch: fetchFn }),
      calls,
    );
    expect(await client.exec("x")).toEqual([{ name: "a b|c", n: "5" }]);
  });

  it("honours the timeout while the request is in flight", async () => {
    vi.useFakeTimers();
    let markInFlight!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      markInFlight = resolve;
    });
    // `version` and `whoami` answered, so the connection is made; everything
    // after them hangs.
    const hang = ((url: string) => {
      if (url.endsWith("/version") || url.endsWith("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              body: [{ version: "3.13.8", client_id: "1" }],
              status: { code: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      markInFlight();
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const client = await webClient(
      new WebQueryTransport({ url: "http://h", apiKey: "K", fetch: hang }),
      [],
    );
    const failure = client.exec("serverinfo", { timeoutMs: 10 }).catch((error: unknown) => error);
    await inFlight;
    await vi.advanceTimersByTimeAsync(10);
    expect(await failure).toMatchObject({ name: "CommandTimeoutError" });
  });

  it("reaches a server over node:http when no fetch is given", async () => {
    let seen: { url?: string | undefined; key?: string | string[] | undefined; body: string } = {
      body: "",
    };
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString()));
      req.on("end", () => {
        seen = { url: req.url, key: req.headers["x-api-key"], body };
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            body: req.url?.endsWith("/version") ? [{ version: "3.13.8" }] : [{ a: "1" }],
            status: { code: 0, message: "ok" },
          }),
        );
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const client = await webClient(
        new WebQueryTransport({ url: `http://127.0.0.1:${port}`, apiKey: "K", serverID: 1 }),
        [],
      );
      expect(await client.exec("whoami x=1")).toEqual([{ a: "1" }]);
      expect(seen.url).toBe("/1/whoami");
      expect(seen.key).toBe("K");
      expect(JSON.parse(seen.body)).toEqual({ x: "1" });
    } finally {
      server.close();
    }
  });

  it("says a server has no guest access when it wants an api key from a guest", async () => {
    const refusing = (async () =>
      new Response(
        JSON.stringify({
          status: { code: 5124, message: "missing apikey", extra_message: "api key missing" },
        }),
        { status: 401 },
      )) as unknown as typeof fetch;
    const client = new QueryClient({
      transport: webQuery({ url: "http://h", guest: true, fetch: refusing }),
    });
    const failure = await client.connect().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GuestAccessError);
    expect((failure as GuestAccessError).code).toBe(ErrorCode.APIKeyMissing);
    expect((failure as GuestAccessError).message).toContain("TeamSpeak 3 has none");
    expect((failure as GuestAccessError).cause).toBeInstanceOf(ServerError);
  });

  it("leaves a wrong api key, and 5124 for a key holder, as the server's error", async () => {
    for (const [code, apiKey] of [
      [5122, "wrong"],
      [5124, "key"],
    ] as const) {
      const refusing = (async () =>
        new Response(JSON.stringify({ status: { code, message: "no" } }), {
          status: 401,
        })) as unknown as typeof fetch;
      const client = new QueryClient({
        transport: webQuery({ url: "http://h", apiKey, fetch: refusing }),
      });
      const failure = await client.connect().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ServerError);
      expect(failure).not.toBeInstanceOf(GuestAccessError);
    }
  });
});
