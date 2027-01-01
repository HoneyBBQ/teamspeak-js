import { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, sshQuery, tcpQuery, webQuery } from "./index.js";
import type {
  QueryClientOptions,
  QueryEventCategory,
  QueryTransport,
  QueryTransportDescriptor,
  SshChannel,
  SshClient,
  SshOptions,
  TcpQueryOptions,
  WebQueryOptions,
} from "./index.js";
import {
  CommandTimeoutError,
  ErrorCode,
  NotConnectedError,
  ServerError,
  TeamspeakError,
  asClientDBID,
  floodWaitMs,
  type CommandLine,
  type LineMiddleware,
  createChannel,
  iterateClientDatabase,
  listBans,
  listChannels,
} from "@honeybbq/teamspeak";
import { GuestAccessError, MissingDependencyError, QueryAuthError } from "./errors.js";
import { defaultQueryShouldRetry } from "./reconnect.js";

afterEach(() => {
  vi.useRealTimers();
});

function deferred<T = void>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A transport that records what is sent and lets the test answer. */
class FakeTransport implements QueryTransport {
  supportsNotifications: boolean;
  sent: string[] = [];
  onLine: ((line: string) => void) | null = null;
  onClose: ((error: Error | undefined) => void) | null = null;
  closed = false;
  /** Set by {@link tcpClientOn}: ends the socket the bridge made last. */
  dropStream: ((error: Error) => void) | undefined;
  /** Answer commands automatically, so a test can drive a whole connect(). */
  auto: ((line: string) => string[] | undefined) | undefined;
  #waiters: Array<() => void> = [];

  constructor(supportsNotifications = true) {
    this.supportsNotifications = supportsNotifications;
  }

  async send(line: string): Promise<void> {
    this.sent.push(line);
    for (const waiter of this.#waiters.splice(0)) waiter();
    const lines = this.auto?.(line);
    if (lines) this.receive(...lines);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.onClose?.(undefined);
  }

  /** Wait until n commands have been sent. */
  async sentCount(n: number): Promise<void> {
    while (this.sent.length < n) await new Promise<void>((r) => this.#waiters.push(r));
  }

  receive(...lines: string[]): void {
    for (const line of lines) this.onLine?.(line);
  }
}

/**
 * A client over the real `tcp` transport, with `login` in it, whose socket is
 * a bridge to `fake`: what the client writes is recorded in `fake.sent`, and
 * `fake` answers through its `auto`. `fake.dropStream` ends the current
 * socket, as a connection that reset.
 */
function tcpClientOn(
  fake: FakeTransport,
  login: { name: string; password: string },
  options: Partial<QueryClientOptions> = {},
): QueryClient {
  return new QueryClient({
    ...options,
    transport: tcpQuery({
      host: "ts.example.com",
      login,
      connect: () => {
        let greeted = false;
        const stream: Duplex = new Duplex({
          read() {},
          write(chunk: Buffer, _encoding, callback) {
            // The server's banner comes before its first answer.
            if (!greeted) stream.emit("data", Buffer.from("TS3\n\rWelcome\n\r"));
            greeted = true;
            for (const line of chunk.toString().split("\n")) {
              const text = line.replace(/\r$/, "");
              if (text !== "") void fake.send(text);
              // A server answers `quit` by closing the connection.
              if (text === "quit") {
                fake.closed = true;
                queueMicrotask(() => stream.destroy());
              }
            }
            callback();
          },
          final(callback) {
            fake.closed = true;
            callback();
          },
          destroy(error, callback) {
            fake.closed = true;
            callback(error);
          },
        });
        fake.closed = false;
        fake.onLine = (line) => stream.emit("data", Buffer.from(`${line}\n\r`));
        fake.dropStream = (error) => stream.destroy(error);
        return stream;
      },
    }),
  });
}

/** A client over `transport`, opened through a custom descriptor. */
function clientOn(
  transport: FakeTransport,
  options: Partial<QueryClientOptions> = {},
): QueryClient {
  return new QueryClient({ ...options, transport: custom(transport) });
}

function custom(transport: QueryTransport): QueryTransportDescriptor {
  return { open: async () => transport };
}

/** Answer every command with `ok`, and `version` with a row. */
function autoOk(transport: FakeTransport, version = "3.13.8"): void {
  transport.auto = (line) =>
    line.startsWith("version")
      ? [`version=${version} build=1 platform=Linux`, "error id=0 msg=ok"]
      : ["error id=0 msg=ok"];
}

/**
 * A connected client over a fresh fake transport, with `events` off so that
 * connecting sends nothing but `version`. `baseline` is how many lines that
 * took, so a test asserts on the commands of its own.
 *
 * The transport stops answering by itself once connected: what a test expects
 * to be sent is then exactly what it receives.
 */
async function connected(options: Partial<QueryClientOptions> = {}): Promise<{
  client: QueryClient;
  transport: FakeTransport;
  baseline: number;
}> {
  const transport = new FakeTransport();
  autoOk(transport);
  const client = clientOn(transport, { ...options });
  await client.connect();
  transport.auto = undefined;
  return { client, transport, baseline: transport.sent.length };
}

/**
 * A byte stream a transport reads and writes, with nothing on the other end.
 * `TcpConnector` and an SSH shell both hand one back.
 */
function fakeStream(): Duplex &
  SshChannel & {
    feed(text: string): void;
    writes: string[];
    sentCount(n: number): Promise<void>;
  } {
  const writes: string[] = [];
  const waiters: Array<() => void> = [];
  const stream = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      writes.push(Buffer.from(chunk).toString());
      for (const wake of waiters.splice(0)) wake();
      callback();
    },
  }) as Duplex &
    SshChannel & {
      feed(text: string): void;
      writes: string[];
      sentCount(n: number): Promise<void>;
    };
  stream.writes = writes;
  stream.feed = (text) => stream.emit("data", Buffer.from(text));
  stream.sentCount = async (n: number): Promise<void> => {
    while (writes.length < n) await new Promise<void>((r) => waiters.push(r));
  };
  return stream;
}

/**
 * The transport of a client the test has just connected, which is not
 * `undefined` then — and is what the accessor exists to hand over.
 */
function liveTransport(client: QueryClient): QueryTransport {
  const transport = client.transport;
  if (transport === undefined) throw new Error("the client has no transport");
  return transport;
}

/** An SSH client that opens a shell over `channel`; the rest is never used. */
function fakeSsh(channel: SshChannel, opened: string[]): SshClient {
  return {
    connect() {
      opened.push("connect");
    },
    shell(_pty, callback) {
      opened.push("shell");
      callback(undefined, channel);
    },
    end() {
      opened.push("end");
    },
    once() {
      return this;
    },
    on() {
      return this;
    },
    off() {
      return this;
    },
  };
}

describe("QueryClient options", () => {
  it("rejects an option that cannot be one, naming the option", () => {
    expect(() => new QueryClient({} as unknown as QueryClientOptions)).toThrow(TypeError);
    expect(
      () => new QueryClient({ transport: { kind: "nope" } } as unknown as QueryClientOptions),
    ).toThrow(TypeError);
    expect(() => tcpQuery({ host: "" })).toThrow(TypeError);
    expect(() => webQuery({ url: "http://h", apiKey: "" })).toThrow(TypeError);
    expect(() =>
      tcpQuery({ host: "h", login: "serveradmin" } as unknown as TcpQueryOptions),
    ).toThrow(/login is \{ name, password \}/);
    expect(() => tcpQuery({ host: "h", login: { name: "", password: "p" } })).toThrow(
      /login\.name/,
    );
  });

  // The login moved into tcpQuery. A plain-JavaScript caller still passing the
  // old top-level option must be told, not left unauthenticated.
  it("refuses the old top-level `login`, naming where it went", () => {
    expect(
      () =>
        new QueryClient({
          transport: tcpQuery({ host: "h" }),
          login: { name: "u", password: "p" },
        } as unknown as QueryClientOptions),
    ).toThrow(/tcpQuery/);
  });

  // A guest connection is a decision that is made out loud: credentials that
  // are missing are an error, and never a guest.
  it("connects as a guest only when `guest: true` says so", () => {
    const guestWeb = webQuery({ url: "http://h", guest: true });
    expect(() => new QueryClient({ transport: guestWeb })).not.toThrow();
    const guestSsh = sshQuery({ host: "h", guest: true, hostKey: () => {} });
    expect(() => new QueryClient({ transport: guestSsh })).not.toThrow();

    const badWeb = (opts: object): (() => unknown) => {
      return () => webQuery(opts as unknown as WebQueryOptions);
    };
    const badSsh = (opts: object): (() => unknown) => {
      return () => sshQuery(opts as unknown as SshOptions);
    };
    // Missing credentials fail closed, and the message names the way out.
    expect(badWeb({ url: "http://h" })).toThrow(/guest/);
    expect(badWeb({ url: "http://h", apiKey: "" })).toThrow(/guest/);
    expect(badSsh({ host: "h", hostKey: () => {} })).toThrow(/username.*guest/);
    expect(badSsh({ host: "h", username: "guest", hostKey: () => {} })).toThrow(/password.*guest/);
    // `guest` is not a switch, and does not combine with a credential.
    expect(badWeb({ url: "http://h", guest: false })).toThrow(TypeError);
    expect(badWeb({ url: "http://h", guest: true, apiKey: "k" })).toThrow(TypeError);
    expect(badSsh({ host: "h", guest: true, password: "p", hostKey: () => {} })).toThrow(TypeError);
    expect(badSsh({ host: "h", guest: true, username: "serveradmin", hostKey: () => {} })).toThrow(
      TypeError,
    );
    // The host key policy is still required of a guest.
    expect(badSsh({ host: "h", guest: true })).toThrow(/hostKey/);
  });

  it("rejects a number that is out of range, naming the option", () => {
    expect(() => tcpQuery({ host: "h", port: 0 })).toThrow(RangeError);
    expect(() => tcpQuery({ host: "h", port: 70_000 })).toThrow(RangeError);
    expect(
      () =>
        new QueryClient({
          transport: { open: async () => null as never },
          server: { port: 0 },
        }),
    ).toThrow(RangeError);
  });

  it("rejects an unknown notification category", () => {
    const nonsense = { categories: ["nope"] } as unknown as { categories: QueryEventCategory[] };
    expect(
      () =>
        new QueryClient({
          transport: tcpQuery({ host: "h" }),
          events: nonsense,
        }),
    ).toThrow(TypeError);
  });

  // The transport says whether it can deliver notifications; asking for them
  // on one that cannot is the caller's mistake, and is reported where it is
  // made rather than leaving a listener that never runs.
  it("refuses `events` on the WebQuery transport, at construction", () => {
    const web = webQuery({ url: "http://h", apiKey: "k" });
    expect(() => new QueryClient({ transport: web, events: { categories: ["server"] } })).toThrow(
      TypeError,
    );
    expect(() => new QueryClient({ transport: web })).not.toThrow();
    // With a custom descriptor that leaves supportsNotifications unset, the
    // capability is only known once it is opened.
    const offline = new FakeTransport(false);
    expect(() => clientOn(offline, { events: { categories: ["server"] } })).not.toThrow();
  });

  // The entry point's own default: no transport is no client.
  it("requires a transport", () => {
    expect(() => new QueryClient({} as QueryClientOptions)).toThrow(/transport/);
  });
});

describe("QueryClient lifecycle", () => {
  it("runs login, use, version, whoami and the registrations, in that order", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = tcpClientOn(
      transport,
      { name: "serveradmin", password: "pw" },
      {
        server: { id: 1 },
        nickname: "bot",
        events: { categories: ["server", "channel", "textserver", "textchannel", "textprivate"] },
      },
    );

    await client.connect();

    expect(transport.sent).toEqual([
      "login client_login_name=serveradmin client_login_password=pw",
      "use sid=1 client_nickname=bot",
      "version",
      "whoami",
      "servernotifyregister event=server",
      "servernotifyregister event=channel id=0",
      "servernotifyregister event=textserver",
      "servernotifyregister event=textchannel",
      "servernotifyregister event=textprivate",
      "clientlist -uid -groups -away -voice",
    ]);
    expect(client.status).toBe("connected");
    expect(client.serverFamily).toBe("ts3");
  });

  it("asks for the categories it was given, and for none when none are named", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = clientOn(transport, {
      server: { id: 1 },
      events: { categories: ["textprivate", "bans"] },
    });
    await client.connect();
    expect(transport.sent.filter((l) => l.startsWith("servernotifyregister"))).toEqual([
      "servernotifyregister event=textprivate",
      "servernotifyregister event=bans",
    ]);
    // The channel and server events come from those categories, so leaving
    // them out registers for neither.
    expect(transport.sent.some((l) => /event=(channel|server)\b/.test(l))).toBe(false);

    const quiet = new FakeTransport();
    autoOk(quiet);
    const silent = clientOn(quiet, { server: { id: 1 } });
    await silent.connect();
    expect(quiet.sent).toEqual(["use sid=1", "version", "whoami"]);

    // Naming none is a mistake, not a way to ask for none.
    expect(() => clientOn(quiet, { events: { categories: [] } })).toThrow(TypeError);
  });

  // Measured on TeamSpeak 3 3.13.8 and TeamSpeak 6 6.0.0 (raw TCP and SSH):
  // with no server selected `servernotifyregister` and `clientlist` are refused
  // with 1024, while `version` and `whoami` answer.
  it("connects with no server and registers the events on the first use", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = clientOn(transport, { events: { categories: ["textprivate"] } });
    await client.connect();
    expect(client.status).toBe("connected");
    expect(transport.sent).toEqual(["version", "whoami"]);

    await client.use({ id: 1 });
    expect(transport.sent.slice(2)).toEqual([
      "use sid=1",
      "whoami",
      "servernotifyregister event=textprivate",
      "clientlist -uid -groups -away -voice",
    ]);

    // Registered once: a later use only reads the roster again.
    transport.sent.length = 0;
    await client.use({ id: 2 });
    expect(transport.sent).toEqual(["use sid=2", "whoami", "clientlist -uid -groups -away -voice"]);
  });

  it("reads the family from the server's version", async () => {
    const transport = new FakeTransport();
    autoOk(transport, "6.0.0-beta13.1");
    const client = clientOn(transport);
    expect(client.serverFamily).toBe("unknown");
    await client.connect();
    expect(client.serverFamily).toBe("ts6");
  });

  it("closes the transport and reports the failure when setting up fails", async () => {
    const transport = new FakeTransport();
    transport.auto = (line) =>
      line.startsWith("login") ? ["error id=520 msg=invalid\\sloginname"] : ["error id=0 msg=ok"];
    const client = tcpClientOn(transport, { name: "u", password: "wrong" });

    await expect(client.connect()).rejects.toBeInstanceOf(ServerError);
    expect(client.status).toBe("disconnected");
    expect(transport.closed).toBe(true);
  });

  it("emits connected, and disconnected on an explicit teardown", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = clientOn(transport);
    const seen: string[] = [];
    client.on("connected", (e) => seen.push(`connected reconnected=${e.reconnected}`));
    client.on("disconnected", (e) => seen.push(`disconnected willReconnect=${e.willReconnect}`));

    await client.connect();
    await client.disconnect();

    expect(seen).toEqual(["connected reconnected=false", "disconnected willReconnect=false"]);
    expect(client.status).toBe("disconnected");
    await expect(client.exec("whoami")).rejects.toBeInstanceOf(NotConnectedError);
  });

  it("refuses a second connect while one is connected", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = clientOn(transport);
    await client.connect();
    await expect(client.connect()).rejects.toThrow("already connecting or connected");
  });

  it("fails what is waiting when the connection drops", async () => {
    const { client, transport, baseline } = await connected();

    const answered = client.exec("whoami");
    await transport.sentCount(baseline + 1);
    transport.onClose?.(new Error("reset"));

    await expect(answered).rejects.toBeInstanceOf(NotConnectedError);
    expect(client.status).toBe("disconnected");
  });

  it("disconnects when the enclosing scope ends", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    let client!: QueryClient;
    {
      await using scoped = clientOn(transport);
      client = scoped;
      await scoped.connect();
    }
    expect(client.status).toBe("disconnected");
  });
});

describe("QueryClient commands", () => {
  it("runs the typed commands, with the rows before the error as the answer", async () => {
    const { client, transport, baseline } = await connected();

    const channels = listChannels(client);
    await transport.sentCount(baseline + 1);
    transport.receive(
      "cid=1 pid=0 channel_order=0 channel_name=Lobby|cid=2 pid=0 channel_order=1 channel_name=Two",
      "error id=0 msg=ok",
    );

    expect((await channels).map((c) => c.name)).toEqual(["Lobby", "Two"]);
  });

  // ServerQuery takes the password itself; the voice protocol wants the hash.
  it("sends a channel password as it is", async () => {
    const { client, transport, baseline } = await connected();

    const created = createChannel(client, { name: "Room", password: "hunter2" });
    await transport.sentCount(baseline + 1);
    transport.receive("cid=7", "error id=0 msg=ok");
    await created;

    expect(transport.sent[baseline]).toContain("channel_password=hunter2");
  });

  it("sends a typed command through the command middleware, and a raw line without it", async () => {
    const seen: string[] = [];
    const { client, transport, baseline } = await connected({
      commandMiddleware: [
        (next) => (request, options) => {
          seen.push(String(request.command));
          return next(request, options);
        },
      ],
    });

    const typed = client.send({ command: "whoami" });
    await transport.sentCount(baseline + 1);
    transport.receive("client_id=1", "error id=0 msg=ok");
    await typed;
    const raw = client.exec("whoami");
    await transport.sentCount(baseline + 2);
    transport.receive("client_id=1", "error id=0 msg=ok");
    await raw;

    // The typed command went through the middleware; the raw line did not.
    expect(seen).toEqual(["whoami"]);
  });

  it("walks a paged command until the server reports the end", async () => {
    const { client, transport, baseline } = await connected();

    const seen: bigint[] = [];
    const walk = (async () => {
      for await (const entry of iterateClientDatabase(client, { pageSize: 2 })) {
        seen.push(entry.databaseID);
      }
    })();
    await transport.sentCount(baseline + 1);
    transport.receive("cldbid=1 client_nickname=a|cldbid=2 client_nickname=b", "error id=0 msg=ok");
    await transport.sentCount(baseline + 2);
    transport.receive("cldbid=3 client_nickname=c|cldbid=4 client_nickname=d", "error id=0 msg=ok");
    await transport.sentCount(baseline + 3);
    transport.receive("error id=1281 msg=database\\sempty\\sresult\\sset");
    await walk;

    expect(seen).toEqual([1n, 2n, 3n, 4n].map(asClientDBID));
    expect(transport.sent.slice(baseline)).toEqual([
      "clientdblist start=0 duration=2",
      "clientdblist start=2 duration=2",
      "clientdblist start=4 duration=2",
    ]);
  });

  // The server answers an empty list with 1281 rather than with no rows.
  it("reads an empty list as empty, not as a refusal", async () => {
    const { client, transport, baseline } = await connected();

    const bans = listBans(client);
    await transport.sentCount(baseline + 1);
    transport.receive("error id=1281 msg=database\\sempty\\sresult\\sset");

    expect(await bans).toEqual([]);
  });

  it("rejects with the server's error", async () => {
    const { client, transport, baseline } = await connected();

    const answered = client.exec("channeldelete cid=9");
    await transport.sentCount(baseline + 1);
    transport.receive("error id=768 msg=invalid\\schannelID");

    await expect(answered).rejects.toBeInstanceOf(ServerError);
    await expect(answered).rejects.toMatchObject({ code: ErrorCode.ChannelInvalidID });
  });

  it("sends one command at a time, in order", async () => {
    const { client, transport, baseline } = await connected();

    const first = client.exec("first");
    const second = client.exec("second");
    await transport.sentCount(baseline + 1);
    expect(transport.sent.slice(baseline)).toEqual(["first"]);

    transport.receive("a=1", "error id=0 msg=ok");
    await transport.sentCount(baseline + 2);
    transport.receive("b=2", "error id=0 msg=ok");

    expect(await first).toEqual([{ a: "1" }]);
    expect(await second).toEqual([{ b: "2" }]);
  });

  // With no return_code, a late answer would otherwise be taken for the next
  // command's.
  it("discards the answer of a command that gave up waiting", async () => {
    const { client, transport, baseline } = await connected();
    vi.useFakeTimers();

    const slow = client.exec("slow", { timeoutMs: 10 }).catch((error: unknown) => error);
    await transport.sentCount(baseline + 1);
    await vi.advanceTimersByTimeAsync(10);
    expect(await slow).toBeInstanceOf(CommandTimeoutError);

    const next = client.exec("next");
    await transport.sentCount(baseline + 2);
    transport.receive("late=1", "error id=0 msg=ok", "mine=1", "error id=0 msg=ok");

    expect(await next).toEqual([{ mine: "1" }]);
  });

  it("does not mistake a notification for part of an answer", async () => {
    const { client, transport, baseline } = await connected();

    const answered = client.exec("whoami");
    await transport.sentCount(baseline + 1);
    transport.receive("notifytextmessage targetmode=3 msg=hi", "client_id=1", "error id=0 msg=ok");

    expect(await answered).toEqual([{ client_id: "1" }]);
  });

  it("logs in and selects a server with the query's own syntax", async () => {
    const { client, transport, baseline } = await connected();

    const login = client.login("serveradmin", "pa ss");
    await transport.sentCount(baseline + 1);
    transport.receive("error id=0 msg=ok");
    await login;
    const used = client.use({ id: 1 }, { nickname: "probe bot" });
    await transport.sentCount(baseline + 2);
    transport.receive("error id=0 msg=ok");
    // The client asks who it is on the new server.
    await transport.sentCount(baseline + 3);
    transport.receive("client_id=5", "error id=0 msg=ok");
    await used;
    const byPort = client.use({ port: 9987 });
    await transport.sentCount(baseline + 4);
    transport.receive("error id=0 msg=ok");
    await transport.sentCount(baseline + 5);
    transport.receive("client_id=6", "error id=0 msg=ok");
    await byPort;

    expect(transport.sent.slice(baseline)).toEqual([
      "login client_login_name=serveradmin client_login_password=pa\\sss",
      "use sid=1 client_nickname=probe\\sbot",
      "whoami",
      "use port=9987",
      "whoami",
    ]);
  });

  it("registers for a notification category", async () => {
    const { client, transport, baseline } = await connected();
    const registered = client.registerNotifications("channel", 0);
    await transport.sentCount(baseline + 1);
    transport.receive("error id=0 msg=ok");
    // The roster is read again once the server has accepted it.
    await transport.sentCount(baseline + 2);
    transport.receive("error id=0 msg=ok");
    await registered;
    expect(transport.sent.slice(baseline)).toEqual([
      "servernotifyregister event=channel id=0",
      "clientlist -uid -groups -away -voice",
    ]);
  });

  it("unregisters one category, one channel, or everything", async () => {
    const { client, transport, baseline } = await connected();
    const calls = [
      () => client.unregisterNotifications("server"),
      () => client.unregisterNotifications("channel", 3),
      () => client.unregisterNotifications(),
    ];
    for (const [i, call] of calls.entries()) {
      const done = call();
      await transport.sentCount(baseline + i + 1);
      transport.receive("error id=0 msg=ok");
      await done;
    }
    expect(transport.sent.slice(baseline)).toEqual([
      "servernotifyunregister event=server",
      "servernotifyunregister event=channel id=3",
      "servernotifyunregister",
    ]);
  });

  it("logs out", async () => {
    const { client, transport, baseline } = await connected();
    const done = client.logout();
    await transport.sentCount(baseline + 1);
    transport.receive("error id=0 msg=ok");
    await done;
    expect(transport.sent.slice(baseline)).toEqual(["logout"]);
  });

  // The voice protocol leaves out the fields a row repeats; ServerQuery never
  // does, so a row that lacks one must stay without it.
  it("does not complete a row from the row before it", async () => {
    const { client, transport, baseline } = await connected();
    const answered = client.exec("x");
    await transport.sentCount(baseline + 1);
    transport.receive("a=1 b=2|a=3", "error id=0 msg=ok");
    expect(await answered).toEqual([{ a: "1", b: "2" }, { a: "3" }]);
  });

  it("does not take the late answer of a slow send for the next command's", async () => {
    vi.useFakeTimers();
    const slowStarted = deferred();
    const releaseSlow = deferred();
    const slowFinished = deferred();
    const nextSent = deferred();
    // A transport whose send carries the whole round trip.
    class SlowTransport extends FakeTransport {
      override async send(line: string): Promise<void> {
        this.sent.push(line);
        if (line.startsWith("version")) {
          this.receive("version=3.13.8 build=1 platform=Linux", "error id=0 msg=ok");
          return;
        }
        if (line.startsWith("whoami")) {
          this.receive("client_id=1", "error id=0 msg=ok");
          return;
        }
        if (line === "slow") {
          slowStarted.resolve();
          await releaseSlow.promise;
          this.receive("late=1", "error id=0 msg=ok");
          slowFinished.resolve();
          return;
        }
        if (line === "next") nextSent.resolve();
      }
    }
    const transport = new SlowTransport();
    const client = clientOn(transport);
    await client.connect();

    const slow = client.exec("slow", { timeoutMs: 5 }).catch((error: unknown) => error);
    await slowStarted.promise;
    await vi.advanceTimersByTimeAsync(5);
    expect(await slow).toBeInstanceOf(CommandTimeoutError);

    const next = client.exec("next");
    await nextSent.promise;
    releaseSlow.resolve();
    await slowFinished.promise;
    transport.receive("mine=1", "error id=0 msg=ok");

    expect(await next).toEqual([{ mine: "1" }]);
  });

  it("rejects with the transport's error when a send fails, and expects no answer", async () => {
    const nextSent = deferred();
    class FailingTransport extends FakeTransport {
      fail = true;
      override async send(line: string): Promise<void> {
        this.sent.push(line);
        if (line.startsWith("version")) {
          this.receive("version=3.13.8 build=1 platform=Linux", "error id=0 msg=ok");
          return;
        }
        if (line.startsWith("whoami")) {
          this.receive("client_id=1", "error id=0 msg=ok");
          return;
        }
        if (this.fail) {
          this.fail = false;
          throw new Error("http 502");
        }
        if (line === "b") nextSent.resolve();
      }
    }
    const transport = new FailingTransport();
    const client = clientOn(transport);
    await client.connect();

    await expect(client.exec("a")).rejects.toThrow("http 502");
    const next = client.exec("b");
    await nextSent.promise;
    transport.receive("ok=1", "error id=0 msg=ok");
    expect(await next).toEqual([{ ok: "1" }]);
  });

  // ftinitupload answers `error id=0` and reports its refusal in the row.
  it("reads a refused transfer negotiation as the error it is", async () => {
    const { client, transport, baseline } = await connected();

    const refused = client.exec("ftinitupload clientftfid=2 name=/a cid=1");
    await transport.sentCount(baseline + 1);
    transport.receive(
      "clientftfid=2 status=2058 msg=file\\sis\\sin\\suse size=0",
      "error id=0 msg=ok",
    );
    await expect(refused).rejects.toMatchObject({ code: 2058 });

    const granted = client.exec("ftinitupload clientftfid=3 name=/a cid=1");
    await transport.sentCount(baseline + 2);
    transport.receive("clientftfid=3 serverftfid=1 ftkey=k port=30033", "error id=0 msg=ok");
    expect(await granted).toEqual([
      { clientftfid: "3", serverftfid: "1", ftkey: "k", port: "30033" },
    ]);
  });
});

// The seams: a caller with its own socket, its own SSH client, or neither.
// Measured on TeamSpeak 3 3.13.8 (raw TCP) and TeamSpeak 6 6.0.0 (SSH): a
// client over the flood limit gets this line for each command, and the command
// is not run.
const FLOODED = "error id=524 msg=client\\sis\\sflooding extra_msg=please\\swait\\s2\\sseconds";

describe("QueryClient flood refusals", () => {
  it("rejects with the server's error and sends nothing more", async () => {
    const { client, transport, baseline } = await connected();
    vi.useFakeTimers();
    const failure = client.exec("whoami").catch((error: unknown) => error);
    await transport.sentCount(baseline + 1);
    transport.receive(FLOODED);
    const error = await failure;
    expect(error).toBeInstanceOf(ServerError);
    expect((error as ServerError).code).toBe(ErrorCode.ClientIsFlooding);
    expect(floodWaitMs(error)).toBe(2_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(transport.sent).toHaveLength(baseline + 1);
  });

  it("fails a connect that is refused while connecting", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const answer = transport.auto!;
    transport.auto = (line) => (line === "whoami" ? [FLOODED] : answer(line));
    const client = clientOn(transport);
    await expect(client.connect()).rejects.toMatchObject({ code: ErrorCode.ClientIsFlooding });
    expect(transport.sent).toEqual(["version", "whoami"]);
  });
});

describe("QueryClient line middleware", () => {
  const seenBy =
    (seen: CommandLine[]): LineMiddleware =>
    (next) =>
    (line, options) => {
      seen.push(line);
      return next(line, options);
    };

  it("passes typed, raw and the client's own lines, in the order given", async () => {
    const seen: CommandLine[] = [];
    const order: string[] = [];
    const tag =
      (name: string): LineMiddleware =>
      (next) =>
      (line, options) => {
        order.push(`${name}:${line.name}`);
        return next(line, options);
      };
    const transport = new FakeTransport();
    autoOk(transport);
    const client = tcpClientOn(
      transport,
      { name: "u", password: "p w" },
      {
        server: { id: 1 },
        events: { categories: ["server"] },
        lineMiddleware: [tag("outer"), tag("inner"), seenBy(seen)],
      },
    );
    await client.connect();
    // Login, use, version, whoami and the registrations are the client's own.
    expect(seen.map((l) => l.name)).toEqual([
      "login",
      "use",
      "version",
      "whoami",
      "servernotifyregister",
      "clientlist",
    ]);
    expect(order.slice(0, 2)).toEqual(["outer:login", "inner:login"]);
    // The line as written, escaped.
    expect(seen[0]!.text).toBe("login client_login_name=u client_login_password=p\\sw");

    seen.length = 0;
    await client.exec("whoami");
    await client.send({ command: "clientinfo", params: [["clid", 4]] });
    expect(seen.map((l) => l.text)).toEqual(["whoami", "clientinfo clid=4"]);
    await client.disconnect();
  });

  it("does not pass the quit that close() says", async () => {
    const seen: CommandLine[] = [];
    const transport = new FakeTransport();
    autoOk(transport);
    const client = tcpClientOn(
      transport,
      { name: "u", password: "p" },
      {
        lineMiddleware: [seenBy(seen)],
      },
    );
    await client.connect();
    await client.disconnect();
    expect(transport.sent).toContain("quit");
    expect(seen.map((l) => l.name)).not.toContain("quit");
  });

  it("holds every later command behind a middleware that waits, in order", async () => {
    const entered = deferred();
    const release = deferred();
    const holding: LineMiddleware = (next) => async (line, options) => {
      if (line.name === "first") {
        entered.resolve();
        await release.promise;
      }
      return next(line, options);
    };
    const { client, transport, baseline } = await connected({ lineMiddleware: [holding] });
    vi.useFakeTimers();
    const first = client.exec("first");
    const second = client.exec("second");
    await entered.promise;
    await vi.advanceTimersByTimeAsync(20);
    expect(transport.sent).toHaveLength(baseline);
    release.resolve();
    await transport.sentCount(baseline + 1);
    expect(transport.sent.slice(baseline)).toEqual(["first"]);
    transport.receive("a=1", "error id=0 msg=ok");
    await first;
    await transport.sentCount(baseline + 2);
    transport.receive("b=2", "error id=0 msg=ok");
    expect(await second).toEqual([{ b: "2" }]);
    expect(transport.sent.slice(baseline)).toEqual(["first", "second"]);
  });

  it("starts the timeout at the command's turn, and bounds the middleware's wait", async () => {
    const entered = deferred();
    const hung: LineMiddleware = (next) => (line, options) => {
      if (line.name !== "held") return next(line, options);
      entered.resolve();
      return new Promise(() => {});
    };
    const { client } = await connected({ lineMiddleware: [hung] });
    vi.useFakeTimers();
    let settled = false;
    const failure = client
      .exec("held", { timeoutMs: 30 })
      .catch((error: unknown) => error)
      .finally(() => {
        settled = true;
      });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(29);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await failure).toBeInstanceOf(CommandTimeoutError);
  });

  it("aborts the signal of a line it holds when the caller aborts", async () => {
    let signal: AbortSignal | undefined;
    const entered = deferred();
    const holding: LineMiddleware = (next) => (line, options) => {
      if (line.name !== "held") return next(line, options);
      signal = options.signal;
      entered.resolve();
      return new Promise(() => {});
    };
    const { client } = await connected({ lineMiddleware: [holding] });
    const reason = new Error("stop");
    const caller = new AbortController();
    const failed = expect(client.exec("held", { signal: caller.signal })).rejects.toBe(reason);
    await entered.promise;
    expect(signal?.aborted).toBe(false);
    caller.abort(reason);
    await failed;
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toBe(reason);
  });

  it("aborts a held line on disconnect, rejects it with NotConnectedError, and never writes it", async () => {
    let signal: AbortSignal | undefined;
    const entered = deferred();
    const holding: LineMiddleware = (next) => async (line, options) => {
      if (line.name !== "held") return next(line, options);
      signal = options.signal;
      entered.resolve();
      await new Promise<void>((resolve) =>
        options.signal.addEventListener("abort", () => resolve()),
      );
      return next(line, options);
    };
    const { client, transport, baseline } = await connected({ lineMiddleware: [holding] });
    const held = expect(client.exec("held")).rejects.toBeInstanceOf(NotConnectedError);
    const queued = expect(client.exec("second")).rejects.toBeInstanceOf(NotConnectedError);
    await entered.promise;
    await client.disconnect();
    await held;
    await queued;
    expect(signal?.aborted).toBe(true);
    expect(transport.sent.slice(baseline)).toEqual([]);
  });

  it("sends again with a call of next, which a refusal does not stop", async () => {
    const twice: LineMiddleware = (next) => async (line, options) => {
      try {
        return await next(line, options);
      } catch {
        return next(line, options);
      }
    };
    const { client, transport, baseline } = await connected({ lineMiddleware: [twice] });
    const answered = client.exec("whoami");
    await transport.sentCount(baseline + 1);
    transport.receive(FLOODED);
    await transport.sentCount(baseline + 2);
    transport.receive("client_id=1", "error id=0 msg=ok");
    expect(await answered).toEqual([{ client_id: "1" }]);
    expect(transport.sent.slice(baseline)).toEqual(["whoami", "whoami"]);
  });

  it("fires onSent when the line is handed to the connection, once", async () => {
    const entered = deferred();
    const release = deferred();
    let waiting = false;
    const twice: LineMiddleware = (next) => async (line, options) => {
      if (waiting) {
        entered.resolve();
        await release.promise;
      }
      try {
        return await next(line, options);
      } catch {
        return next(line, options);
      }
    };
    const { client, transport, baseline } = await connected({ lineMiddleware: [twice] });
    let sent = 0;
    waiting = true;
    const answered = client.exec("whoami", { onSent: () => sent++ });
    await entered.promise;
    expect(sent).toBe(0);
    release.resolve();
    await transport.sentCount(baseline + 1);
    transport.receive("error id=1 msg=x");
    await transport.sentCount(baseline + 2);
    transport.receive("error id=0 msg=ok");
    await answered;
    expect(sent).toBe(1);
  });
});

describe("QueryClient transport seams", () => {
  it("opens a tcp connection through the connect it was given", async () => {
    vi.useFakeTimers();
    const stream = fakeStream();
    const dialled: Array<[string, number]> = [];
    const client = new QueryClient({
      transport: tcpQuery({
        host: "ts.example.com",
        port: 10011,
        connect: (host, port) => {
          dialled.push([host, port]);
          return stream;
        },
      }),
    });

    expect(client.transport).toBeUndefined();
    expect(client.remoteHost).toBeUndefined();
    const connecting = client.connect();
    await stream.sentCount(1);
    // The server's two-line banner, then the version and whoami the setup asks for.
    stream.feed("TS3\n\rWelcome to the TeamSpeak 3 ServerQuery interface.\n\r");
    liveTransport(client).onLine?.("version=3.13.8 build=1 platform=Linux");
    liveTransport(client).onLine?.("error id=0 msg=ok");
    // The next command is sent once that answer is read.
    await stream.sentCount(2);
    liveTransport(client).onLine?.("client_id=1");
    liveTransport(client).onLine?.("error id=0 msg=ok");
    await connecting;

    expect(dialled).toEqual([["ts.example.com", 10011]]);
    expect(client.remoteHost).toBe("ts.example.com");
    // The live transport is readable, and says what it can do.
    expect(liveTransport(client).supportsNotifications).toBe(true);
    const disconnecting = client.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    await disconnecting;
    expect(client.transport).toBeUndefined();
    expect(client.remoteHost).toBeUndefined();
  });

  it("uses an SSH client it was handed, without a handshake of its own", async () => {
    vi.useFakeTimers();
    const channel = fakeStream();
    const opened: string[] = [];
    const client = new QueryClient({
      // A supplied connection carries no login: it authenticated already.
      transport: sshQuery({
        host: "ts.example.com",
        connection: fakeSsh(channel, opened),
      }),
    });

    const connecting = client.connect();
    await channel.sentCount(1);
    expect(opened).toContain("shell");
    channel.feed("TS3\n\rWelcome to the TeamSpeak 3 ServerQuery interface.\n\r");
    liveTransport(client).onLine?.("version=6.0.0-beta13.1 build=1 platform=Linux");
    liveTransport(client).onLine?.("error id=0 msg=ok");
    // The next command is sent once that answer is read.
    await channel.sentCount(2);
    liveTransport(client).onLine?.("client_id=1");
    liveTransport(client).onLine?.("error id=0 msg=ok");
    await connecting;

    // `connect` is what dials and authenticates; a client the caller handed
    // over is one they say is connected already.
    expect(opened).not.toContain("connect");
    expect(client.serverFamily).toBe("ts6");
    expect(client.remoteHost).toBe("ts.example.com");
    const disconnecting = client.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    await disconnecting;
    expect(client.remoteHost).toBeUndefined();
    // The session is released once the channel is closed, which is what
    // releases an SSH connection the caller handed over.
    channel.destroy();
    expect(opened).toContain("end");
  });

  it("asks an SSH factory for a client, and rejects a connect that is not one", async () => {
    vi.useFakeTimers();
    const channel = fakeStream();
    let made = 0;
    const client = new QueryClient({
      transport: sshQuery({
        host: "h",
        connection: async () => {
          made++;
          return fakeSsh(channel, []);
        },
      }),
    });

    const connecting = client.connect();
    await channel.sentCount(1);
    channel.feed("TS3\n\rWelcome.\n\r");
    liveTransport(client).onLine?.("version=3.13.8 build=1 platform=Linux");
    liveTransport(client).onLine?.("error id=0 msg=ok");
    // The next command is sent once that answer is read.
    await channel.sentCount(2);
    liveTransport(client).onLine?.("client_id=1");
    liveTransport(client).onLine?.("error id=0 msg=ok");
    await connecting;

    expect(made).toBe(1);
    const disconnecting = client.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    await disconnecting;

    expect(() => tcpQuery({ host: "h", connect: "nope" } as unknown as TcpQueryOptions)).toThrow(
      TypeError,
    );
    expect(() =>
      sshQuery({
        host: "h",
        username: "u",
        password: "p",
        connection: 3,
      } as unknown as SshOptions),
    ).toThrow(TypeError);
  });
});

describe("QueryClient.remoteHost", () => {
  it("normalizes IPv6 brackets and ports on tcpQuery and sshQuery, and is undefined when disconnected", async () => {
    const tcpDesc = tcpQuery({ host: "[::1]", connect: () => fakeStream() });
    expect(tcpDesc.remoteHost).toBe("::1");

    const sshDesc = sshQuery({
      host: "[2001:db8::1]",
      connection: fakeSsh(fakeStream(), []),
    });
    expect(sshDesc.remoteHost).toBe("2001:db8::1");

    const hostPortDesc = tcpQuery({ host: "127.0.0.1:10011", connect: () => fakeStream() });
    expect(hostPortDesc.remoteHost).toBe("127.0.0.1");

    // Through QueryClient lifecycle with a custom descriptor that carries bracketed IPv6
    const transport = new FakeTransport();
    autoOk(transport);
    const client = new QueryClient({
      transport: {
        supportsNotifications: true,
        remoteHost: "[::1]",
        open: async () => transport,
      },
    });
    expect(client.remoteHost).toBeUndefined();
    await client.connect();
    expect(client.remoteHost).toBe("::1");
    await client.disconnect();
    expect(client.remoteHost).toBeUndefined();
  });

  it("is always undefined for webQuery, before and during connection", async () => {
    const fetchFn = (async (url: string) =>
      new Response(
        JSON.stringify({
          body: url.endsWith("/version")
            ? [{ version: "6.0.0", build: "1", platform: "Linux" }]
            : [{ client_id: "1" }],
          status: { code: 0, message: "ok" },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const desc = webQuery({ url: "http://127.0.0.1:10080", apiKey: "k", fetch: fetchFn });
    expect(desc.remoteHost).toBeUndefined();
    const client = new QueryClient({ transport: desc });
    expect(client.remoteHost).toBeUndefined();
    await client.connect();
    expect(client.remoteHost).toBeUndefined();
    await client.disconnect();
    expect(client.remoteHost).toBeUndefined();
  });
});

describe("QueryClient errors", () => {
  it("names the missing package in the error an ssh transport needs", () => {
    const error = new MissingDependencyError();
    expect(error).toBeInstanceOf(TeamspeakError);
    expect(error.package).toBe("ssh2");
    expect(error.message).toContain("ssh2");
  });

  it("keeps the ssh login name in an authentication failure", () => {
    const error = new QueryAuthError("serveradmin", "SSH authentication failed for serveradmin");
    expect(error).toBeInstanceOf(TeamspeakError);
    expect(error.username).toBe("serveradmin");
  });

  // An ssh account the server refuses, a server without guest access, and an
  // ssh2 that is not installed are all facts that do not change between attempts.
  it("never retries what cannot change", () => {
    expect(defaultQueryShouldRetry(new MissingDependencyError())).toBe(false);
    expect(defaultQueryShouldRetry(new QueryAuthError("u", "no"))).toBe(false);
    expect(defaultQueryShouldRetry(new GuestAccessError(new Error("no guest"), 5124))).toBe(false);
    expect(defaultQueryShouldRetry(new ServerError(ErrorCode.ClientInvalidPassword, "bad"))).toBe(
      false,
    );
    // A dropped connection, or a server that stopped answering, is worth one.
    expect(defaultQueryShouldRetry(new Error("socket hang up"))).toBe(true);
  });
});

describe("QueryClient reconnection", () => {
  it("does not retry a connection it never established", async () => {
    vi.useFakeTimers();
    const transport = new FakeTransport();
    let logins = 0;
    transport.auto = (line) => {
      if (line.startsWith("login")) {
        logins++;
        return ["error id=520 msg=invalid\\sloginname"];
      }
      return ["error id=0 msg=ok"];
    };
    const client = tcpClientOn(
      transport,
      { name: "u", password: "wrong" },
      { reconnect: { backoff: { initialDelayMs: 1 } } },
    );

    await expect(client.connect()).rejects.toBeInstanceOf(ServerError);
    await vi.advanceTimersByTimeAsync(10_000);

    // `connect()` is the caller's to retry; the option only covers a session
    // that dropped after it was established.
    expect(logins).toBe(1);
    expect(client.status).toBe("disconnected");
  });

  it("stops at a login the reconnect attempt is refused", async () => {
    const transport = new FakeTransport();
    let logins = 0;
    transport.auto = (line) => {
      if (line.startsWith("version")) {
        return ["version=3.13.8 build=1 platform=Linux", "error id=0 msg=ok"];
      }
      if (line.startsWith("login")) {
        // Accepted once, so the first connection succeeds; refused after, so
        // the reconnect attempt cannot get in.
        return ++logins === 1 ? ["error id=0 msg=ok"] : ["error id=520 msg=invalid\\sloginname"];
      }
      return ["error id=0 msg=ok"];
    };
    const client = tcpClientOn(
      transport,
      { name: "u", password: "pw" },
      { reconnect: { backoff: { initialDelayMs: 1, jitter: 0 } } },
    );
    const seen: Array<{ error: Error | undefined; willReconnect: boolean }> = [];
    client.on("disconnected", (e) => seen.push(e));

    await client.connect();
    vi.useFakeTimers();
    transport.dropStream?.(new Error("reset"));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(seen[0]?.willReconnect).toBe(true);
    // The attempt's login is refused, so the loop stops and says so.
    expect(seen.at(-1)?.willReconnect).toBe(false);
    expect(logins).toBe(2);
    expect(client.status).toBe("disconnected");
  });

  it.each([
    ["use", "error id=1033 msg=server\\sis\\snot\\srunning", false],
    ["use", "error id=1538 msg=invalid\\sparameter", false],
    ["use", "error id=524 msg=client\\sis\\sflooding", true],
    ["whoami", "error id=1538 msg=invalid\\sparameter", true],
  ])("after a drop, a refused %s (%s) retries: %s", async (command, refusal, retries) => {
    const transport = new FakeTransport();
    let sessions = 0;
    transport.auto = (line) => {
      if (line.startsWith("version")) {
        return ["version=3.13.8 build=1 platform=Linux", "error id=0 msg=ok"];
      }
      if (line.startsWith("login")) sessions++;
      if (line.startsWith(command) && sessions > 1) return [refusal];
      return ["error id=0 msg=ok"];
    };
    const client = tcpClientOn(
      transport,
      { name: "u", password: "pw" },
      {
        server: { id: 1 },
        reconnect: { backoff: { initialDelayMs: 1, maxDelayMs: 1, jitter: 0, maxAttempts: 4 } },
      },
    );
    await client.connect();
    vi.useFakeTimers();
    transport.dropStream?.(new Error("reset"));
    await vi.advanceTimersByTimeAsync(10_000);

    // A `use` the server refuses ends the loop at the first attempt, unless it
    // is the flood limit, which clears by itself; another command is not one
    // of the two that say the target or the account is wrong.
    expect(sessions > 2).toBe(retries);
  });

  it("reconnects a dropped session, and says so when it has", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = clientOn(transport, {
      reconnect: { backoff: { initialDelayMs: 1, jitter: 0 } },
    });
    const reconnects: boolean[] = [];
    client.on("connected", (e) => reconnects.push(e.reconnected));

    await client.connect();
    vi.useFakeTimers();
    // The loop's own attempt is answered the same way the first connection
    // was; the transport keeps answering by itself for that reason.
    transport.onClose?.(new Error("reset"));
    // Advance past the 1 ms backoff and the empty-row quiet window on whoami.
    await vi.advanceTimersByTimeAsync(100);
    expect(client.status).toBe("connected");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(reconnects).toEqual([false, true]);
    await client.disconnect();
  });

  it("does not reconnect after a deliberate disconnect", async () => {
    const transport = new FakeTransport();
    autoOk(transport);
    const client = clientOn(transport, {
      reconnect: { backoff: { initialDelayMs: 1, jitter: 0 } },
    });
    await client.connect();
    await client.disconnect();
    vi.useFakeTimers();
    const dropped = transport.sent.length;
    transport.onClose?.(new Error("reset"));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(client.status).toBe("disconnected");
    expect(transport.sent.length).toBe(dropped);
  });
});

describe("QueryClient idle sessions", () => {
  // The server closes a raw TCP or SSH session that sent no command for 300
  // seconds (measured, TeamSpeak 3 3.13.8 and TeamSpeak 6 6.0.0-beta13.1). The
  // client leaves that to the caller: see docs/flood-control.md.
  it("sends nothing of its own while idle", async () => {
    const fake = new FakeTransport();
    autoOk(fake);
    const client = tcpClientOn(fake, { name: "u", password: "p" });
    await client.connect();
    const sent = fake.sent.length;
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fake.sent).toHaveLength(sent);
    await client.disconnect();
  });

  it("no longer takes keepAliveMs", () => {
    const options = {
      transport: { open: async () => new FakeTransport() },
      keepAliveMs: 1,
    } as const;
    // The option is gone from the type, and a stale caller is not told to change.
    expect(() => new QueryClient(options as unknown as QueryClientOptions)).not.toThrow();
  });
});
