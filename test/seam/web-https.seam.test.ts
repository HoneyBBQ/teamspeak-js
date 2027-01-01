import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer, globalAgent, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { rootCertificates } from "node:tls";
import { describe, expect, it, onTestFinished } from "vitest";
import { QueryClient, WebQueryTransport, webQuery } from "@honeybbq/teamspeak/query";
import { fetchTrusting } from "./helpers/trusting-fetch.js";

// Test-only material: see test/fixtures/tls/README.md.
const dir = new URL("../fixtures/tls/", import.meta.url);
const ca = readFileSync(new URL("ca.pem", dir));
const cert = readFileSync(new URL("server.pem", dir));
const key = readFileSync(new URL("server.key", dir));

const answers: Record<string, unknown[]> = {
  version: [{ version: "3.13.8", build: "1", platform: "Linux" }],
  whoami: [{ virtualserver_status: "online", client_id: "1", client_nickname: "serveradmin" }],
};

/** An HTTPS WebQuery stand-in on a free port; its URL. */
async function listen(): Promise<string> {
  const server: Server = createServer({ cert, key }, (req, res) => {
    const name = (req.url ?? "").split("/").pop() ?? "";
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ body: answers[name] ?? [], status: { code: 0, message: "ok" } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    const closing = once(server, "close");
    server.close();
    await closing;
  });
  return `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("WebQuery over HTTPS", () => {
  it("answers over HTTPS through a fetch that trusts the CA", async () => {
    const url = await listen();
    const client = new QueryClient({
      transport: webQuery({ url, apiKey: "k", fetch: fetchTrusting(ca) }),
    });
    onTestFinished(() => client.disconnect().catch(() => {}));
    await client.connect();
    expect(client.serverFamily).toBe("ts3");
  });

  it("answers through the default fetch once Node trusts the CA", async () => {
    const url = await listen();
    const before = globalAgent.options.ca;
    globalAgent.options.ca = [...rootCertificates, ca.toString()];
    try {
      const client = new QueryClient({ transport: webQuery({ url, apiKey: "k" }) });
      onTestFinished(() => client.disconnect().catch(() => {}));
      await client.connect();
      expect(client.serverFamily).toBe("ts3");
    } finally {
      globalAgent.options.ca = before;
    }
  });

  it("refuses a certificate the default fetch does not trust, and fails closed", async () => {
    const url = await listen();
    const client = new QueryClient({ transport: webQuery({ url, apiKey: "k" }) });
    const failure = await client.connect().then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    const text = `${failure?.message} ${(failure?.cause as Error | undefined)?.message ?? ""}`;
    expect(text).toMatch(/certificate|issuer/i);
  });

  it("refuses with a caller fetch whose CA is not the server's", async () => {
    const url = await listen();
    const other = Buffer.from(cert); // the leaf alone is not the issuer
    const client = new QueryClient({
      transport: webQuery({ url, apiKey: "k", fetch: fetchTrusting(other) }),
    });
    await expect(client.connect()).rejects.toThrow();
  });

  it("refuses a scheme the default fetch does not speak, at construction", () => {
    for (const url of ["ftp://h", "ws://h", "file:///x"]) {
      expect(() => new WebQueryTransport({ url, apiKey: "k" })).toThrow(TypeError);
    }
    expect(() => new WebQueryTransport({ url: "not a url", apiKey: "k" })).toThrow(TypeError);
  });

  it("accepts http: and https: URLs, and any scheme when the caller brings a fetch", () => {
    expect(() => new WebQueryTransport({ url: "http://h:10080", apiKey: "k" })).not.toThrow();
    expect(() => new WebQueryTransport({ url: "https://h:10443", apiKey: "k" })).not.toThrow();
    const fetchFn = (() => Promise.reject(new Error("unused"))) as unknown as typeof fetch;
    expect(
      () => new WebQueryTransport({ url: "unix://h", apiKey: "k", fetch: fetchFn }),
    ).not.toThrow();
  });
});
