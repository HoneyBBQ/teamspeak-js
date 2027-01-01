import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import {
  createServer as createNetServer,
  type AddressInfo,
  type Server as NetServer,
} from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import { asChannelID, escape } from "@honeybbq/teamspeak";
import { Client, Resolver, generateIdentitySync } from "@honeybbq/teamspeak/client";
import { FileTransfer, classicAvatarPath } from "@honeybbq/teamspeak/file/classic";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";
import { FakeVoiceServer } from "./helpers/fake-voice-server.js";

const identity = generateIdentitySync(0);
const CID = asChannelID(1n);

interface FakeFtServer {
  readonly port: number;
  readonly host: string;
  readonly connections: Array<{
    readonly localAddress: string;
    readonly key: string;
    readonly bytes: Buffer;
  }>;
  close(): Promise<void>;
}

/**
 * Local TCP file-transfer server expecting a 16-byte transfer key followed by
 * `expectedBytes` of upload data, then closing the socket cleanly (as TS3/TS6 do).
 */
async function startFakeFtServer(
  host: "127.0.0.1" | "::1",
  expectedByKey: Map<string, number>,
): Promise<FakeFtServer> {
  const connections: FakeFtServer["connections"] = [];
  const server: NetServer = createNetServer((socket) => {
    const chunks: Buffer[] = [];
    let key: string | undefined;
    let totalData = 0;

    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (key === undefined && buf.length >= 16) {
        key = buf.subarray(0, 16).toString("utf8");
      }
      if (key !== undefined) {
        const expected = expectedByKey.get(key) ?? 0;
        const payload = buf.subarray(16);
        totalData = payload.length;
        if (totalData >= expected) {
          connections.push({
            localAddress: socket.localAddress ?? host,
            key,
            bytes: Buffer.from(payload.subarray(0, expected)),
          });
          socket.end();
        }
      }
    });
  });
  server.listen(0, host);
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    host,
    connections,
    close: async () => {
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}

describe("Discovery -> remoteHost -> Classic FT seam", () => {
  it("resolves SRV alias to 127.0.0.1 while keeping Client.address as the alias and dials FT automatically", async () => {
    const expectedByKey = new Map<string, number>();
    const storedSizes = new Map<string, number>();
    const clientUpdates: Array<Record<string, string>> = [];
    let nextKeySeq = 1;

    const ftServer = await startFakeFtServer("127.0.0.1", expectedByKey);
    onTestFinished(() => ftServer.close().catch(() => {}));

    const voiceServer = await FakeVoiceServer.start({
      family: 4,
      onCommand: (ctx) => {
        if (ctx.name === "ftinitupload") {
          const ftkey = `seamftkey${String(nextKeySeq++).padStart(7, "0")}`;
          const size = Number(ctx.params["size"] ?? "0");
          const name = ctx.params["name"] ?? "";
          expectedByKey.set(ftkey, size);
          // Classic avatars uploaded as /avatar_<md5> are stored by the server under /avatar_<uid-hex>.
          if (ctx.params["cid"] === "0" && name.startsWith("/avatar_")) {
            storedSizes.set(`0:${classicAvatarPath(client.uid)}`, size);
          } else {
            storedSizes.set(`${ctx.params["cid"]}:${name}`, size);
          }
          ctx.send(
            `notifystartupload clientftfid=${ctx.params["clientftfid"]} serverftfid=${nextKeySeq} ftkey=${ftkey} port=${ftServer.port} seekpos=0`,
          );
          ctx.replyError(0, "ok");
          return;
        }
        if (ctx.name === "ftgetfileinfo") {
          const key = `${ctx.params["cid"]}:${ctx.params["name"]}`;
          const size = storedSizes.get(key) ?? 0;
          ctx.send(
            `notifyfileinfo cid=${ctx.params["cid"]} name=${escape(ctx.params["name"] ?? "")} size=${size} datetime=1700000000`,
          );
          ctx.replyError(0, "ok");
          return;
        }
        if (ctx.name === "clientupdate") {
          clientUpdates.push({ ...ctx.params });
          ctx.replyError(0, "ok");
          return;
        }
        ctx.replyError(0, "ok");
      },
    });
    onTestFinished(() => voiceServer.close().catch(() => {}));

    const resolver = new Resolver({
      resolveSrv: async (name) => {
        if (name === "_ts3._udp.voice.alias.invalid") {
          return [{ name: "127.0.0.1", port: voiceServer.port, priority: 1, weight: 1 }];
        }
        return [];
      },
    });

    const client = new Client(identity, "voice.alias.invalid", "AliasBot", { resolver });
    onTestFinished(() => client.disconnect({ signal: AbortSignal.timeout(100) }).catch(() => {}));
    await client.connect({ signal: AbortSignal.timeout(5_000) });

    // Client keeps the configured alias in .address, and exposes the resolved bare host in .remoteHost.
    expect(client.address).toBe("voice.alias.invalid");
    expect(client.remoteHost).toBe("127.0.0.1");

    const ft = new FileTransfer(client);
    const payload = new TextEncoder().encode("srv-alias-file-payload");
    await ft.upload(CID, "/hello.txt", payload, { overwrite: true });

    const avatarBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const expectedMd5 = createHash("md5").update(avatarBytes).digest("hex");
    const avatarHash = await ft.uploadAvatar(avatarBytes);

    expect(avatarHash).toBe(expectedMd5);
    expect(ftServer.connections).toHaveLength(2);
    expect(ftServer.connections[0]!.bytes.equals(Buffer.from(payload))).toBe(true);
    expect(ftServer.connections[1]!.bytes.equals(Buffer.from(avatarBytes))).toBe(true);
    expect(clientUpdates).toContainEqual(
      expect.objectContaining({ client_flag_avatar: expectedMd5 }),
    );
  });

  it("resolves TSDNS alias to 127.0.0.1 and dials Classic FT automatically", async () => {
    const expectedByKey = new Map<string, number>();
    const storedSizes = new Map<string, number>();

    const ftServer = await startFakeFtServer("127.0.0.1", expectedByKey);
    onTestFinished(() => ftServer.close().catch(() => {}));

    const voiceServer = await FakeVoiceServer.start({
      family: 4,
      onCommand: (ctx) => {
        if (ctx.name === "ftinitupload") {
          const ftkey = "tsdnsftkey000001";
          const size = Number(ctx.params["size"] ?? "0");
          expectedByKey.set(ftkey, size);
          storedSizes.set(`${ctx.params["cid"]}:${ctx.params["name"]}`, size);
          ctx.send(
            `notifystartupload clientftfid=${ctx.params["clientftfid"]} serverftfid=1 ftkey=${ftkey} port=${ftServer.port} seekpos=0`,
          );
          ctx.replyError(0, "ok");
          return;
        }
        if (ctx.name === "ftgetfileinfo") {
          const size = storedSizes.get(`${ctx.params["cid"]}:${ctx.params["name"]}`) ?? 0;
          ctx.send(
            `notifyfileinfo cid=${ctx.params["cid"]} name=${escape(ctx.params["name"] ?? "")} size=${size} datetime=1700000000`,
          );
          ctx.replyError(0, "ok");
          return;
        }
        ctx.replyError(0, "ok");
      },
    });
    onTestFinished(() => voiceServer.close().catch(() => {}));

    // Local TCP TSDNS server returning `127.0.0.1:<voicePort>` for `voice.alias.invalid`.
    const tsdnsServer: NetServer = createNetServer((socket) => {
      socket.once("data", (data) => {
        const query = data.toString("utf8").trim();
        if (query === "voice.alias.invalid") {
          socket.end(`127.0.0.1:${voiceServer.port}\r\n`);
        } else {
          socket.end("404\r\n");
        }
      });
    });
    tsdnsServer.listen(0, "127.0.0.1");
    await once(tsdnsServer, "listening");
    onTestFinished(async () => {
      const closed = once(tsdnsServer, "close");
      tsdnsServer.close();
      await closed;
    });
    const tsdnsPort = (tsdnsServer.address() as AddressInfo).port;

    const resolver = new Resolver({
      resolveSrv: async (name) => {
        if (name === "_tsdns._tcp.alias.invalid") {
          return [{ name: "127.0.0.1", port: tsdnsPort, priority: 1, weight: 1 }];
        }
        return [];
      },
    });

    const client = new Client(identity, "voice.alias.invalid", "TsdnsBot", { resolver });
    onTestFinished(() => client.disconnect({ signal: AbortSignal.timeout(100) }).catch(() => {}));
    await client.connect({ signal: AbortSignal.timeout(5_000) });

    expect(client.address).toBe("voice.alias.invalid");
    expect(client.remoteHost).toBe("127.0.0.1");

    const data = new TextEncoder().encode("via-tsdns");
    await new FileTransfer(client).upload(CID, "/tsdns.txt", data, { overwrite: true });
    expect(ftServer.connections).toHaveLength(1);
    expect(ftServer.connections[0]!.bytes.equals(Buffer.from(data))).toBe(true);
  });

  it("strips brackets and port on IPv6 [::1]:<port> so remoteHost === '::1' and FT dials ::1", async () => {
    const expectedByKey = new Map<string, number>();
    const storedSizes = new Map<string, number>();

    const ftServer = await startFakeFtServer("::1", expectedByKey);
    onTestFinished(() => ftServer.close().catch(() => {}));

    const voiceServer = await FakeVoiceServer.start({
      family: 6,
      onCommand: (ctx) => {
        if (ctx.name === "ftinitupload") {
          const ftkey = "ipv6ftkey0000001";
          const size = Number(ctx.params["size"] ?? "0");
          expectedByKey.set(ftkey, size);
          storedSizes.set(`${ctx.params["cid"]}:${ctx.params["name"]}`, size);
          ctx.send(
            `notifystartupload clientftfid=${ctx.params["clientftfid"]} serverftfid=1 ftkey=${ftkey} port=${ftServer.port} seekpos=0`,
          );
          ctx.replyError(0, "ok");
          return;
        }
        if (ctx.name === "ftgetfileinfo") {
          const size = storedSizes.get(`${ctx.params["cid"]}:${ctx.params["name"]}`) ?? 0;
          ctx.send(
            `notifyfileinfo cid=${ctx.params["cid"]} name=${escape(ctx.params["name"] ?? "")} size=${size} datetime=1700000000`,
          );
          ctx.replyError(0, "ok");
          return;
        }
        ctx.replyError(0, "ok");
      },
    });
    onTestFinished(() => voiceServer.close().catch(() => {}));

    const client = new Client(identity, `[::1]:${voiceServer.port}`, "IPv6Bot");
    onTestFinished(() => client.disconnect({ signal: AbortSignal.timeout(100) }).catch(() => {}));
    await client.connect({ signal: AbortSignal.timeout(5_000) });

    expect(client.address).toBe(`[::1]:${voiceServer.port}`);
    expect(client.remoteHost).toBe("::1");

    const payload = new TextEncoder().encode("ipv6-classic-ft");
    await new FileTransfer(client).upload(CID, "/ipv6.txt", payload, { overwrite: true });
    expect(ftServer.connections).toHaveLength(1);
    expect(ftServer.connections[0]!.bytes.equals(Buffer.from(payload))).toBe(true);
  });

  it("reports remoteHost === undefined on webQuery, refuses FT without host override, and succeeds with explicit host", async () => {
    const expectedByKey = new Map<string, number>();
    const ftServer = await startFakeFtServer("127.0.0.1", expectedByKey);
    onTestFinished(() => ftServer.close().catch(() => {}));

    let uploadedSize = 0;
    const httpServer: HttpServer = createHttpServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const name = (req.url ?? "").split("/").pop()?.split("?")[0] ?? "";
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, string>) : {};
        res.setHeader("content-type", "application/json");
        if (name === "version") {
          res.end(
            JSON.stringify({
              body: [{ version: "3.13.8", build: "1", platform: "Linux" }],
              status: { code: 0, message: "ok" },
            }),
          );
          return;
        }
        if (name === "whoami") {
          res.end(
            JSON.stringify({
              body: [{ virtualserver_status: "online", client_id: "1", client_nickname: "admin" }],
              status: { code: 0, message: "ok" },
            }),
          );
          return;
        }
        if (name === "ftinitupload") {
          const ftkey = "webqftkey0000001";
          uploadedSize = Number(parsed["size"] ?? "0");
          expectedByKey.set(ftkey, uploadedSize);
          res.end(
            JSON.stringify({
              body: [
                {
                  clientftfid: parsed["clientftfid"] ?? "1",
                  serverftfid: "1",
                  ftkey,
                  port: String(ftServer.port),
                  seekpos: "0",
                },
              ],
              status: { code: 0, message: "ok" },
            }),
          );
          return;
        }
        if (name === "ftgetfileinfo") {
          res.end(
            JSON.stringify({
              body: [
                {
                  cid: parsed["cid"] ?? "1",
                  name: parsed["name"] ?? "/web.txt",
                  size: String(uploadedSize),
                  datetime: "1700000000",
                },
              ],
              status: { code: 0, message: "ok" },
            }),
          );
          return;
        }
        res.end(JSON.stringify({ body: [], status: { code: 0, message: "ok" } }));
      });
    });
    httpServer.listen(0, "127.0.0.1");
    await once(httpServer, "listening");
    onTestFinished(async () => {
      const closed = once(httpServer, "close");
      httpServer.close();
      await closed;
    });

    const port = (httpServer.address() as AddressInfo).port;
    const queryClient = new QueryClient({
      transport: webQuery({ url: `http://127.0.0.1:${port}`, apiKey: "k" }),
    });
    onTestFinished(() => queryClient.disconnect().catch(() => {}));
    await queryClient.connect();

    expect(queryClient.remoteHost).toBeUndefined();

    const payload = new TextEncoder().encode("explicit-host-override");
    const unboundFt = new FileTransfer(queryClient);
    await expect(unboundFt.upload(CID, "/web.txt", payload, { overwrite: true })).rejects.toThrow(
      TypeError,
    );

    const boundFt = new FileTransfer(queryClient, { host: "127.0.0.1" });
    await boundFt.upload(CID, "/web.txt", payload, { overwrite: true });
    expect(ftServer.connections).toHaveLength(1);
    expect(ftServer.connections[0]!.bytes.equals(Buffer.from(payload))).toBe(true);
  });
});
