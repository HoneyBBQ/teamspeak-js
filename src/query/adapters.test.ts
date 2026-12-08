import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { TeamspeakError } from "@honeybbq/teamspeak";
import { defaultWebFetch as nonNodeWebFetch } from "./default-web-fetch.js";
import { defaultWebFetch as nodeWebFetch } from "./node-web-fetch.js";
import { defaultTcpConnect as nonNodeTcpConnect } from "./default-tcp-connect.js";
import { defaultTcpConnect as nodeTcpConnect } from "./node-tcp-connect.js";
import { openDefaultSshConnection as nonNodeSshConnect } from "./default-ssh-connect.js";
import { openDefaultSshConnection as nodeSshConnect } from "./node-ssh-connect.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("non-Node default runtime adapters", () => {
  it("exports identical TypeScript signatures between node-* and default-* pairs", () => {
    expectTypeOf(nonNodeWebFetch).toEqualTypeOf(nodeWebFetch);
    expectTypeOf(nonNodeTcpConnect).toEqualTypeOf(nodeTcpConnect);
    expectTypeOf(nonNodeSshConnect).toEqualTypeOf(nodeSshConnect);
  });

  it("default-web-fetch delegates to globalThis.fetch and rejects with TeamspeakError if absent", async () => {
    const reply = new Response('{"status":{"code":0,"message":"ok"}}', { status: 200 });
    const spy = vi.fn<typeof fetch>().mockResolvedValue(reply);
    vi.stubGlobal("fetch", spy);

    const res = await nonNodeWebFetch("https://example.com/1/version", { method: "POST" });
    expect(res).toBe(reply);
    expect(spy).toHaveBeenCalledWith("https://example.com/1/version", { method: "POST" });

    vi.stubGlobal("fetch", undefined);
    await expect(nonNodeWebFetch("https://example.com/1/version")).rejects.toBeInstanceOf(
      TeamspeakError,
    );
  });

  it("default-tcp-connect throws a clear TeamspeakError directing callers to connect or webQuery", () => {
    expect(() => nonNodeTcpConnect("127.0.0.1", 10011)).toThrow(TeamspeakError);
    expect(() => nonNodeTcpConnect("127.0.0.1", 10011)).toThrow(/node:net|webQuery/);
  });

  it("default-ssh-connect rejects with a clear TeamspeakError directing callers to connection or webQuery", async () => {
    const attempt = nonNodeSshConnect({
      host: "127.0.0.1",
      port: 10022,
      login: { username: "serveradmin", password: "pw", guest: false },
      decision: { kind: "insecure" },
      signal: undefined,
    });
    await expect(attempt).rejects.toBeInstanceOf(TeamspeakError);
    await expect(attempt).rejects.toThrow(/ssh2|webQuery/);
  });
});
