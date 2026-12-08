/**
 * Live tests of streams: two or three voice clients on a real server, signalling
 * a stream between them.
 *
 * Opt-in like the rest of the integration suite: they run only when
 * TEAMSPEAK_ADDR is set. On a TeamSpeak 6 server they exercise the whole flow;
 * on a TeamSpeak 3 server only that streams are refused up front, and the rest
 * skips. The server needs a second channel (TEAMSPEAK_PASSWORD_CHANNEL) for the
 * tests that move a client.
 *
 *   TEAMSPEAK_ADDR=127.0.0.1:9988 pnpm vitest run --project integration src/stream/streams.integration.test.ts --reporter=verbose
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { TestContext } from "vitest";
import {
  CommandTimeoutError,
  ErrorCode,
  NotConnectedError,
  ServerError,
  asChannelID,
  escape,
  moveClient,
  whoAmI,
} from "@honeybbq/teamspeak";
import type { ChannelID, CommandMiddleware, Unsubscribe } from "@honeybbq/teamspeak";
import { Client, generateIdentitySync } from "@honeybbq/teamspeak/client";
import {
  StreamCommandName,
  StreamJoinDeniedError,
  StreamPayloadTooLargeError,
  Streams,
  StreamsUnsupportedError,
  type JoinRequest,
  type JoinRequestClosed,
  type PeerClosed,
  type PublishedStream,
  type StreamEnded,
  type StreamInfo,
  type StreamStoppedEvent,
  type StreamView,
  type StreamViewerEvent,
  type StreamWarning,
  type ViewerPeer,
} from "@honeybbq/teamspeak/stream";
import { shouldSkip, strictSkip } from "../../strict-skip.js";

const MAX_COMMAND_LINE_BYTES = 9_150;

const ADDR = process.env["TEAMSPEAK_ADDR"];
const SERVER_PASSWORD = process.env["TEAMSPEAK_SERVER_PASSWORD"] ?? "";
const DEFAULT_CHANNEL = process.env["TEAMSPEAK_DEFAULT_CHANNEL"] ?? "";
const OTHER_CHANNEL = process.env["TEAMSPEAK_PASSWORD_CHANNEL"] ?? "";
const OTHER_CHANNEL_PASSWORD = process.env["TEAMSPEAK_PASSWORD_CHANNEL_PASSWORD"] ?? "";
const SKIP = !ADDR;
const EVENT_MS = 8_000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Connect a client, trying again: a datagram can be dropped, and the server's anti-flood is touchy. */
async function connectClient(
  nickname: string,
  channel = DEFAULT_CHANNEL,
  commandMiddleware: CommandMiddleware[] = [],
): Promise<Client> {
  const client = new Client(generateIdentitySync(8), ADDR!, nickname, {
    serverPassword: SERVER_PASSWORD,
    defaultChannel: channel,
    commandMiddleware,
    ...(channel === OTHER_CHANNEL ? { defaultChannelPassword: OTHER_CHANNEL_PASSWORD } : {}),
  });
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect({ signal: AbortSignal.timeout(10_000) });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      await sleep(2_000);
    }
  }
  await client.view.whenReady({ signal: AbortSignal.timeout(10_000) });
  await sleep(300);
  return client;
}

/** Poll until `condition` holds; fail after `ms`. */
async function until(condition: () => boolean, ms = EVENT_MS): Promise<void> {
  for (const end = Date.now() + ms; !condition(); await sleep(20)) {
    if (Date.now() > end) throw new Error("the condition never held");
  }
}

/** Resolve with what `register`'s listener gets first and `match` accepts; reject after EVENT_MS. */
function first<T>(
  label: string,
  register: (listener: (value: T) => void) => Unsubscribe,
  match: (value: T) => boolean = () => true,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`no ${label} arrived`));
    }, EVENT_MS);
    const off = register((value) => {
      if (!match(value)) return;
      clearTimeout(timer);
      off();
      resolve(value);
    });
  });
}

/** Collect `count` values, in order; reject after EVENT_MS. */
function collect<T>(
  label: string,
  count: number,
  register: (listener: (value: T) => void) => Unsubscribe,
  ms = EVENT_MS,
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const seen: T[] = [];
    const timer = setTimeout(() => {
      off();
      reject(new Error(`only ${seen.length} of ${count} ${label} arrived`));
    }, ms);
    const off = register((value) => {
      seen.push(value);
      if (seen.length < count) return;
      clearTimeout(timer);
      off();
      resolve(seen);
    });
  });
}

/** An SDP-looking text of about `size` characters, with the characters the wire has to escape. */
function sdpLike(size: number): string {
  const lines = [
    "v=0",
    "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "a=group:BUNDLE 0",
    "m=video 9 UDP/TLS/RTP/SAVPF 96 97",
    "c=IN IP4 0.0.0.0",
    "a=rtcp-mux",
    "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
    'a=note:quotes " pipes | back\\slash ünï 日本 😀',
  ];
  let sdp = "";
  for (let i = 0; sdp.length < size; i++) sdp += `${lines[i % lines.length]}\r\n`;
  return sdp.slice(0, size);
}

const candidate = (n: number): { candidate: string; sdpMid: string; sdpMLineIndex: number } => ({
  candidate: `candidate:${n} 1 udp 2122260223 192.168.0.${n % 250} ${50000 + n} typ host generation 0`,
  sdpMid: "0",
  sdpMLineIndex: 0,
});

describe.skipIf(shouldSkip(SKIP, "env-missing", "TEAMSPEAK_ADDR is not set"))(
  "Streams — live",
  { timeout: 30_000 },
  () => {
    let a: Client;
    let b: Client;
    let family: string;
    let alpha: ChannelID;
    let other: ChannelID;
    const extra: Client[] = [];
    const streams: Streams[] = [];

    /** Streams on a client, disposed after the test. */
    function attach(client: Client, options?: { rememberDenied?: boolean }): Streams {
      const s = new Streams(client, options);
      streams.push(s);
      return s;
    }

    function ts6(ctx: TestContext): void {
      if (family !== "ts6") strictSkip(ctx, "stream-ts6", "streams require TS6");
    }

    /** Publish from `a` and have `b` ask, so that the test has an accepted viewer. */
    async function connectedPair(): Promise<{
      publisher: Streams;
      viewer: Streams;
      pub: PublishedStream;
      peer: ViewerPeer;
      view: StreamView;
    }> {
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "pair" });
      const info = await learned;
      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const watching = viewer.watch(info, { message: "pair" });
      const request = await requested;
      const peer = await request.accept(sdpLike(2500));
      const view = await watching;
      return { publisher, viewer, pub, peer, view };
    }

    beforeAll(async () => {
      a = await connectClient("ts-js-stream-a");
      b = await connectClient("ts-js-stream-b");
      family = a.serverCapabilities.family;
      for (const channel of a.view.channels.values()) {
        if (channel.name === DEFAULT_CHANNEL) alpha = channel.id;
        if (channel.name === OTHER_CHANNEL) other = channel.id;
      }
      alpha ??= asChannelID(0n);
      other ??= asChannelID(0n);
    }, 60_000);

    afterEach(async () => {
      const closing = streams.splice(0);
      // Stops what the test published, so the next one starts clean.
      await Promise.all(closing.map((s) => stopAll(s)));
      for (const s of closing) s.dispose();
      for (const client of extra.splice(0)) await client.disconnect().catch(() => {});
      // Both back in the first channel.
      for (const client of [a, b]) {
        if (client.status === "connected" && client.channelID !== alpha && alpha !== 0n) {
          await moveClient(client, client.clientID, alpha).catch(() => {});
        }
      }
      await sleep(300);
    }, 30_000);

    afterAll(async () => {
      for (const client of [a, b, ...extra]) await client?.disconnect().catch(() => {});
    }, 20_000);

    async function stopAll(s: Streams): Promise<void> {
      for (const info of s.list()) {
        // Only streams this client published, which stop() is the way to end.
        if (info.clientId === a.clientID || info.clientId === b.clientID) {
          await a
            .send({
              command: "stopstream",
              params: [
                ["id", info.id],
                ["reason", 0],
              ],
            })
            .catch(() => {});
        }
      }
    }

    it("sees a stream start in its channel, with what the publisher announced", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({
        name: "Demo | stream",
        source: "window",
        audio: true,
        accessibility: "contacts",
        viewerLimit: 4,
      });
      const info = await learned;
      expect(info.id).toBe(pub.id);
      expect(info).toMatchObject({
        clientId: a.clientID,
        name: "Demo | stream",
        source: "window",
        audio: true,
        accessibility: "contacts",
        viewerLimit: 4,
      });
      expect(viewer.list().map((s) => s.id)).toEqual([pub.id]);
      expect(publisher.get(pub.id)?.name).toBe("Demo | stream");
    });

    it("finds a stream that was running before the client came", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const pub = await publisher.publish({ name: "already running", audio: true });
      const late = await connectClient("ts-js-stream-late");
      extra.push(late);
      const seen = attach(late);
      // Nothing announced it to the client: the flag on the client, and a request, did.
      if (seen.list().length === 0)
        await first<StreamInfo>("started", (l) => seen.on("started", l));
      const info = seen.get(pub.id);
      expect(info).toMatchObject({ name: "already running", clientId: a.clientID, audio: true });
      expect(info?.viewers).toBe(0);
    });

    it("finds a stream when the client moves into the channel it runs in", async (ctx) => {
      ts6(ctx);
      if (other === 0n)
        strictSkip(ctx, "env-missing", "TEAMSPEAK_PASSWORD_CHANNEL is not provisioned");
      const late = await connectClient("ts-js-stream-mover", OTHER_CHANNEL);
      extra.push(late);
      const seen = attach(late);
      const publisher = attach(a);
      const pub = await publisher.publish({ name: "in alpha" });
      await sleep(500);
      expect(seen.get(pub.id)).toBeUndefined();
      const learned = first<StreamInfo>("started", (l) => seen.on("started", l));
      await moveClient(late, late.clientID, alpha);
      expect((await learned).id).toBe(pub.id);
    });

    it("knows every stream of a client, and stopping one leaves the other", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const first1 = await publisher.publish({ name: "one" });
      const second = await publisher.publish({ name: "two", source: "camera" });
      expect(first1.id).not.toBe(second.id);
      const late = await connectClient("ts-js-stream-late2");
      extra.push(late);
      const seen = attach(late);
      await first<StreamInfo[]>("both streams", (l) => {
        const check = (): void => {
          if (seen.list().length >= 2) l(seen.list() as StreamInfo[]);
        };
        check();
        return seen.on("started", check);
      });
      expect(
        seen
          .list()
          .map((s) => s.name)
          .sort(),
      ).toEqual(["one", "two"]);

      const stopped = first<StreamStoppedEvent>("stopped", (l) => seen.on("stopped", l));
      await first1.stop();
      expect((await stopped).info.id).toBe(first1.id);
      expect(seen.list().map((s) => s.name)).toEqual(["two"]);
      expect(second.ended).toBe(false);
    });

    it("carries the offer, the answer and the candidates both ways, byte for byte", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "signalling" });
      const info = await learned;

      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const watching = viewer.watch(info, { message: "let me in | please ü" });
      const request = await requested;
      expect(request.viewer.clientId).toBe(b.clientID);
      expect(request.viewer.uid).toBe(b.uid);
      expect(request.message).toBe("let me in | please ü");

      const offer = sdpLike(3000);
      const peer = await request.accept(offer);
      const view = await watching;
      expect(view.offer).toBe(offer);

      const fromViewer = collect<string>("candidates", 12, (l) =>
        peer.on("candidate", (c) => l(c.candidate)),
      );
      const fromPublisher = collect<string>("candidates", 12, (l) =>
        view.on("candidate", (c) => l(c.candidate)),
      );
      const answered = first<string>("answer", (l) => peer.on("answer", l));
      const answer = sdpLike(2800).replace("o=- 4611731400430051336", "o=- 1");
      await view.answer(answer);
      expect(await answered).toBe(answer);
      for (let n = 0; n < 12; n++) {
        await view.sendCandidate(candidate(n));
        await peer.sendCandidate(candidate(100 + n));
      }
      expect(await fromViewer).toEqual(
        Array.from({ length: 12 }, (_, n) => candidate(n).candidate),
      );
      expect(await fromPublisher).toEqual(
        Array.from({ length: 12 }, (_, n) => candidate(100 + n).candidate),
      );
      expect(pub.viewers()).toHaveLength(1);
    });

    it("delivers what the publisher sends right behind the offer to a listener added later", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "early" });
      const info = await learned;
      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const watching = viewer.watch(info);
      const peer = await (await requested).accept(sdpLike(1500));
      // Sent at once, not awaited: the viewer has no listener when they arrive.
      const sent = Promise.all(
        Array.from({ length: 8 }, (_, n) => peer.sendCandidate(candidate(n))),
      );
      const view = await watching;
      await sent;
      await sleep(500);
      const seen: string[] = [];
      view.on("candidate", (c) => seen.push(c.candidate));
      expect(seen).toEqual(Array.from({ length: 8 }, (_, n) => candidate(n).candidate));
    });

    it("hands a message it has no name for to the other end as a raw signal", async (ctx) => {
      ts6(ctx);
      const { peer, view } = await connectedPair();
      const raw = first("signal", (l) => view.on("signal", l));
      await peer.sendSignal("custom", { note: "a b | c" });
      expect(await raw).toMatchObject({ cmd: "custom", args: { note: "a b | c" } });
    });

    it("tells the viewer why a request was denied, and lets it ask again", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "private" });
      const info = await learned;

      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const denied = viewer.watch(info).catch((e: unknown) => e);
      const request = await requested;
      await request.deny({ reason: "Denied | not today" });
      const error = await denied;
      expect(error).toBeInstanceOf(StreamJoinDeniedError);
      expect((error as StreamJoinDeniedError).serverMessage).toBe("Denied | not today");

      // The server forgets a denial.
      const again = first<JoinRequest>("second request", (l) => pub.on("request", l));
      const second = viewer.watch(info);
      const retry = await again;
      await retry.accept(sdpLike(500));
      expect((await second).offer).toBe(sdpLike(500));
    });

    it("leaves a remembered denial unanswered", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a, { rememberDenied: true });
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "remembered" });
      const info = await learned;

      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const denied = viewer.watch(info).catch((e: unknown) => e);
      await (await requested).deny({ reason: "no" });
      expect(await denied).toBeInstanceOf(StreamJoinDeniedError);

      const requests: JoinRequest[] = [];
      pub.on("request", (r) => requests.push(r));
      // Ask again: the server relays it, and the publisher says nothing.
      await expect(viewer.watch(info, { timeoutMs: 2500 })).rejects.toBeInstanceOf(
        CommandTimeoutError,
      );
      expect(requests).toEqual([]);
    });

    it("warns about an offer without audio and still lets the viewer in", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "video only" });
      const info = await learned;

      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const watching = viewer.watch(info);
      const request = await requested;
      const warned = first<StreamWarning>("warning", (l) => publisher.on("warning", l));
      const offer = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n";
      await request.accept(offer);
      expect(await warned).toMatchObject({
        code: "offer-without-audio",
        streamId: pub.id,
        clientId: b.clientID,
      });
      expect(request.state).toBe("accepted");
      expect((await watching).offer).toBe(offer);
    });

    it("tells the publisher a request was withdrawn, and one that the stream ended on", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "withdrawn" });
      const info = await learned;

      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      // The viewer gives up waiting, which withdraws the request.
      const gaveUp = viewer.watch(info, { timeoutMs: 800 }).catch((e: unknown) => e);
      const request = await requested;
      const closed = first<JoinRequestClosed>("closed", (l) => request.on("closed", l));
      expect(await closed).toEqual({ cause: "withdrawn" });
      expect(request.state).toBe("withdrawn");
      await expect(request.accept(sdpLike(100))).rejects.toThrow(/withdrawn/);
      await gaveUp;

      // A request pending when the stream stops ends with it.
      const again = first<JoinRequest>("second request", (l) => pub.on("request", l));
      const waiting = viewer.watch(info).catch((e: unknown) => e);
      const second = await again;
      const ended = first<JoinRequestClosed>("closed", (l) => second.on("closed", l));
      await pub.stop();
      expect(await ended).toEqual({ cause: "ended" });
      await waiting;
    });

    it("closes the publisher's peer when the viewer leaves", async (ctx) => {
      ts6(ctx);
      const { pub, peer, view } = await connectedPair();
      const closed = first<PeerClosed>("closed", (l) => peer.on("closed", l));
      await view.leave();
      expect(await closed).toEqual({ cause: "left" });
      expect(pub.viewers()).toEqual([]);
      expect(view.closed).toBe(true);
    });

    it("ends the viewer's side, with the reason, when the publisher stops", async (ctx) => {
      ts6(ctx);
      const { viewer, pub, peer, view } = await connectedPair();
      const viewClosed = first<PeerClosed>("closed", (l) => view.on("closed", l));
      const stopped = first<StreamStoppedEvent>("stopped", (l) => viewer.on("stopped", l));
      const ended = first<StreamEnded>("ended", (l) => pub.on("ended", l));
      await pub.stop({ reason: 3 });
      expect(await viewClosed).toEqual({ cause: "stopped", reason: 3 });
      expect((await stopped).reason).toBe(3);
      expect(await ended).toEqual({ cause: "stopped", reason: 3 });
      expect(peer.closed).toBe(true);
      expect(viewer.list()).toEqual([]);
    });

    it("asks for a stream that has ended and is told so", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "short" });
      const info = await learned;
      await pub.stop();
      const error = await viewer.watch(info).catch((e: unknown) => e);
      expect((error as Error).name).toBe("StreamEndedError");
      expect(((error as Error).cause as ServerError).code).toBe(ErrorCode.StreamNotFound);
    });

    // A stream that stopped while its watcher was out of the channel is reported to
    // nobody there. The server answers a join request for it with 5635, which
    // proves it is gone.
    it("ends a stream locally when a join request is answered that it does not exist", async (ctx) => {
      ts6(ctx);
      if (other === 0n)
        strictSkip(ctx, "env-missing", "TEAMSPEAK_PASSWORD_CHANNEL is not provisioned");
      const publisher = attach(a);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "unheard stop" });
      const info = await learned;
      await moveClient(b, b.clientID, other, { password: OTHER_CHANNEL_PASSWORD });
      await sleep(500);
      await pub.stop();
      await sleep(1000);
      if (viewer.get(info.id) === undefined)
        strictSkip(
          ctx,
          "stream-stop-race",
          "stream stop notification already removed stream before stale watch",
        );
      const stopped = first<StreamStoppedEvent>("stopped", (l) => viewer.on("stopped", l));
      const error = await viewer.watch(info).catch((e: unknown) => e);
      expect((error as Error).name).toBe("StreamEndedError");
      expect(((error as Error).cause as ServerError).code).toBe(ErrorCode.StreamNotFound);
      expect((await stopped).cause).toBe("gone");
      expect(viewer.list()).toEqual([]);
      const again = await viewer.watch(info).catch((e: unknown) => e);
      expect((again as Error).name).toBe("StreamEndedError");
    });

    it("reports a second request to watch as the server's 5638", async (ctx) => {
      ts6(ctx);
      const { viewer, pub } = await connectedPair();
      // This client has no local session for it, as after a lost one: the server answers.
      const other2 = attach(b);
      const info = viewer.get(pub.id)!;
      const error = await other2.watch(info).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServerError);
      expect((error as ServerError).code).toBe(ErrorCode.StreamAlreadyJoined);
    });

    it("keeps the stream and its signalling when the publisher changes channel", async (ctx) => {
      ts6(ctx);
      if (other === 0n)
        strictSkip(ctx, "env-missing", "TEAMSPEAK_PASSWORD_CHANNEL is not provisioned");
      const { peer, view, viewer } = await connectedPair();
      await moveClient(a, a.clientID, other, { password: OTHER_CHANNEL_PASSWORD });
      await sleep(800);
      expect(view.closed).toBe(false);
      expect(peer.closed).toBe(false);
      expect(viewer.list()).toHaveLength(1);
      const arrived = first<string>("candidate", (l) =>
        peer.on("candidate", (c) => l(c.candidate)),
      );
      await view.sendCandidate(candidate(5));
      expect(await arrived).toBe(candidate(5).candidate);
      // The viewer, still a participant, hears the stop from the other channel.
      const closed = first<PeerClosed>("closed", (l) => view.on("closed", l));
      await peer.close();
      await a.send({
        command: "stopstream",
        params: [
          ["id", view.streamId],
          ["reason", 0],
        ],
      });
      expect((await closed).cause).toBe("stopped");
    });

    it("ends the viewer's side when the publisher disconnects", async (ctx) => {
      ts6(ctx);
      const publisherClient = await connectClient("ts-js-stream-gone");
      extra.push(publisherClient);
      const publisher = attach(publisherClient);
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "going away" });
      const info = await learned;
      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const watching = viewer.watch(info);
      await (await requested).accept(sdpLike(800));
      const view = await watching;
      const closed = first<PeerClosed>("closed", (l) => view.on("closed", l));
      const ended = first<StreamEnded>("ended", (l) => pub.on("ended", l));
      await publisherClient.disconnect();
      // The server reports a publisher that went away as reason 1.
      expect(await closed).toEqual({ cause: "stopped", reason: 1 });
      expect((await ended).cause).toBe("disconnected");
      expect(viewer.list()).toEqual([]);
    });

    it("refuses a payload too long before sending, and carries one at the limit", async (ctx) => {
      ts6(ctx);
      const { peer, view } = await connectedPair();
      await expect(peer.sendOffer("x".repeat(20_000))).rejects.toBeInstanceOf(
        StreamPayloadTooLargeError,
      );
      await expect(
        view.sendCandidate({ candidate: sdpLike(12_000), sdpMid: "0", sdpMLineIndex: 0 }),
      ).rejects.toBeInstanceOf(StreamPayloadTooLargeError);

      // The longest candidate the SDK sends: the line is exactly the limit.
      const wrap = (text: string): number =>
        Buffer.byteLength(
          `streamsignaling id=${escape(view.streamId)} clid=${peer.clientId} json=${escape(
            JSON.stringify({ cmd: "iceCandidate", args: { sdp: text, mid: "0", mLine: 0 } }),
          )}`,
        );
      let text = "a".repeat(MAX_COMMAND_LINE_BYTES - wrap(""));
      while (wrap(text) > MAX_COMMAND_LINE_BYTES) text = text.slice(1);
      expect(wrap(text)).toBe(MAX_COMMAND_LINE_BYTES);
      const arrived = first<string>("long candidate", (l) =>
        peer.on("candidate", (c) => l(c.candidate)),
      );
      await view.sendCandidate({ candidate: text, sdpMid: "0", sdpMLineIndex: 0 });
      expect(await arrived).toBe(text);
    });

    it("delivers a burst of candidates in order", async (ctx) => {
      ts6(ctx);
      const { peer, view } = await connectedPair();
      // The fixture relaxes the antiflood, so they go out as fast as they are issued.
      const got = collect<string>(
        "candidates",
        40,
        (l) => peer.on("candidate", (c) => l(c.candidate)),
        25_000,
      );
      // Issued together: the connection keeps the order they were sent in.
      await Promise.all(Array.from({ length: 40 }, (_, n) => view.sendCandidate(candidate(n))));
      expect(await got).toEqual(Array.from({ length: 40 }, (_, n) => candidate(n).candidate));
    });

    it("ends everything when the client disposes its Streams, and stops nothing it did not publish", async (ctx) => {
      ts6(ctx);
      const { viewer, view, pub } = await connectedPair();
      const closed = first<PeerClosed>("closed", (l) => view.on("closed", l));
      viewer.dispose();
      expect(await closed).toEqual({ cause: "disposed" });
      // The stream is still running for its publisher.
      expect(pub.ended).toBe(false);
      const who = await whoAmI(b);
      expect(who.clientID).toBe(b.clientID);
    });

    it("tells the publisher a viewer left when the viewer disposes, and a viewer the stream stopped when the publisher does", async (ctx) => {
      ts6(ctx);
      const { publisher, viewer, pub, peer } = await connectedPair();
      const peerClosed = first<PeerClosed>("closed", (l) => peer.on("closed", l));
      const left = first<StreamViewerEvent>("viewerLeft", (l) => publisher.on("viewerLeft", l));
      viewer.dispose();
      // What the viewer's dispose sent, seen from the publisher: a leave, not silence.
      expect(await peerClosed).toEqual({ cause: "left" });
      expect((await left).clientId).toBe(b.clientID);
      expect(pub.viewers()).toEqual([]);
      expect(pub.ended).toBe(false);

      // A new viewer, whose publisher then disposes: the stop reaches it.
      const second = attach(b);
      const info =
        second.get(pub.id) ?? (await first<StreamInfo>("started", (l) => second.on("started", l)));
      const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
      const watching = second.watch(info);
      await (await requested).accept(sdpLike(500));
      const view = await watching;
      const viewClosed = first<PeerClosed>("closed", (l) => view.on("closed", l));
      const stopped = first<StreamStoppedEvent>("stopped", (l) => second.on("stopped", l));
      publisher.dispose();
      expect((await viewClosed).cause).toBe("stopped");
      expect((await stopped).info.id).toBe(pub.id);
      expect(second.list()).toEqual([]);
    });

    it("rejects watch of an id nobody announced, without asking the server", async (ctx) => {
      ts6(ctx);
      const viewer = attach(b);
      const t0 = Date.now();
      const error = await viewer
        .watch("00000000-0000-4000-8000-000000000000")
        .catch((e: unknown) => e);
      expect((error as Error).name).toBe("StreamEndedError");
      expect(Date.now() - t0).toBeLessThan(500);
    });

    it("knows who asked from a channel it does not follow, and leaves their remembered denial unanswered", async (ctx) => {
      ts6(ctx);
      if (other === 0n)
        strictSkip(ctx, "env-missing", "TEAMSPEAK_PASSWORD_CHANNEL is not provisioned");
      const publisher = attach(a, { rememberDenied: true });
      const viewer = attach(b);
      const learned = first<StreamInfo>("started", (l) => viewer.on("started", l));
      const pub = await publisher.publish({ name: "across" });
      const info = await learned;
      // The publisher does not follow that channel, so the viewer is out of its view and can still ask.
      await a.send({ command: "channelunsubscribe", params: [["cid", other]] });
      try {
        await moveClient(b, b.clientID, other, { password: OTHER_CHANNEL_PASSWORD });
        await sleep(800);
        expect(a.view.client(b.clientID)).toBeUndefined();

        const requested = first<JoinRequest>("request", (l) => pub.on("request", l));
        const denied = viewer.watch(info).catch((e: unknown) => e);
        const request = await requested;
        expect(request.viewer.clientId).toBe(b.clientID);
        expect(request.viewer.uid).toBe(b.uid);
        expect(request.viewer.nickname).toBe("ts-js-stream-b");
        await request.deny({ reason: "no" });
        expect(await denied).toBeInstanceOf(StreamJoinDeniedError);

        const requests: JoinRequest[] = [];
        pub.on("request", (r) => requests.push(r));
        await expect(viewer.watch(info, { timeoutMs: 2500 })).rejects.toBeInstanceOf(
          CommandTimeoutError,
        );
        expect(requests).toEqual([]);
      } finally {
        await a.send({ command: "channelsubscribe", params: [["cid", other]] }).catch(() => {});
      }
    });

    it("stops a stream whose publish was given up on after it was sent", async (ctx) => {
      ts6(ctx);
      const publisher = attach(a);
      const viewer = attach(b);
      const started = first<StreamInfo>("started", (l) => viewer.on("started", l));
      // Both listened for from the start: the stop follows the announcement within milliseconds.
      const stopped = first<StreamStoppedEvent>("stopped", (l) => viewer.on("stopped", l));
      // Aborted while the command is on its way: the stream may still be announced.
      const abort = new AbortController();
      const publishing = publisher
        .publish({ name: "abandoned", signal: abort.signal })
        .catch((e: unknown) => e);
      setImmediate(() => abort.abort());
      expect(await publishing).toBeInstanceOf(Error);
      const info = await started;
      expect((await stopped).info.id).toBe(info.id);
      expect(viewer.list()).toEqual([]);
      expect(publisher.list()).toEqual([]);
    });

    describe("attributing an announcement to its command by return_code", () => {
      it("answers each of several same-name setupstream commands from one client with its own stream", async (ctx) => {
        ts6(ctx);
        const publisher = attach(a);
        const pubs = await Promise.all(
          [1, 2, 3].map((n) => publisher.publish({ name: "same", viewerLimit: n })),
        );
        try {
          expect(new Set(pubs.map((p) => p.id)).size).toBe(3);
          // Each is the stream of the command that asked for that viewer limit.
          expect(pubs.map((p) => p.info.viewerLimit)).toEqual([1, 2, 3]);
          expect(pubs.every((p) => p.info.clientId === a.clientID)).toBe(true);
        } finally {
          for (const p of pubs) await p.stop().catch(() => {});
        }
      });

      it("answers same-name setupstream commands from two clients, each with its own", async (ctx) => {
        ts6(ctx);
        const pubA = attach(a);
        const pubB = attach(b);
        const [fromA, fromB] = await Promise.all([
          pubA.publish({ name: "same", viewerLimit: 4 }),
          pubB.publish({ name: "same", viewerLimit: 5 }),
        ]);
        try {
          expect([fromA.info.clientId, fromA.info.viewerLimit]).toEqual([a.clientID, 4]);
          expect([fromB.info.clientId, fromB.info.viewerLimit]).toEqual([b.clientID, 5]);
        } finally {
          await fromA.stop().catch(() => {});
          await fromB.stop().catch(() => {});
        }
      });

      // The publisher's own announcement carries the number and other clients'
      // copies do not. If the server ever stops echoing it, this says so, rather
      // than every publish timing out.
      it("echoes the return_code on the publisher's own announcement only", async (ctx) => {
        ts6(ctx);
        const seenByA: Array<Record<string, string>> = [];
        const seenByB: Array<Record<string, string>> = [];
        const offs = [
          a.on("notification", (n) => {
            if (n.name === "notifystreamstarted") seenByA.push(n.params);
          }),
          b.on("notification", (n) => {
            if (n.name === "notifystreamstarted") seenByB.push(n.params);
          }),
        ];
        const publisher = attach(a);
        attach(b);
        try {
          const pub = await publisher.publish({ name: "canary" });
          // Events are delivered after the command's answer, so wait for both copies.
          await until(() =>
            [seenByA, seenByB].every((seen) => seen.some((p) => p["id"] === pub.id)),
          );
          expect(seenByA.find((p) => p["id"] === pub.id)?.["return_code"]).toMatch(/^\d+$/);
          expect(seenByB.find((p) => p["id"] === pub.id)?.["return_code"]).toBeUndefined();
        } finally {
          for (const off of offs) off();
        }
      });

      // Holds a command back by its viewer limit, so a test decides which of two
      // otherwise identical commands reaches the server first.
      function gated(): { middleware: CommandMiddleware; open: (viewerLimit: number) => void } {
        const waiting = new Map<number, () => void>();
        const opened = new Set<number>();
        const middleware: CommandMiddleware = (next) => async (request, options) => {
          const limit = Number(request.params?.find(([k]) => k === "viewer_limit")?.[1]);
          if (request.command === "setupstream" && limit > 0 && !opened.has(limit)) {
            await new Promise<void>((resolve) => waiting.set(limit, resolve));
          }
          return next(request, options);
        };
        return {
          middleware,
          open: (limit) => {
            opened.add(limit);
            waiting.get(limit)?.();
          },
        };
      }

      // The abandoned call's stream and the live call's have one name and
      // differ in nothing but the number; matching by name stopped the live one
      // when it was announced first.
      for (const [first_, firstLimit, secondLimit] of [
        ["abandoned", 1, 2],
        ["live", 2, 1],
      ] as const) {
        it(`keeps the live stream and stops the abandoned one when the ${first_} command is sent first`, async (ctx) => {
          ts6(ctx);
          const gate = gated();
          const publishing = await connectClient("ts-js-stream-gate", DEFAULT_CHANNEL, [
            gate.middleware,
          ]);
          extra.push(publishing);
          const publisher = attach(publishing);
          const viewer = attach(b);
          const stoppedIds: string[] = [];
          const heard: Array<number | undefined> = [];
          viewer.on("started", (info) => heard.push(info.viewerLimit));
          viewer.on("stopped", (e) => stoppedIds.push(e.info.id));

          // Held in the middleware, so the caller gives up before it is sent.
          const abandoned = await publisher
            .publish({ name: "same", viewerLimit: 1, timeoutMs: 100 })
            .catch((e: unknown) => e);
          expect(abandoned).toBeInstanceOf(CommandTimeoutError);
          const live = publisher.publish({ name: "same", viewerLimit: 2 });

          gate.open(firstLimit);
          // Heard as an event: an abandoned stream is stopped as soon as it is known.
          await until(() => heard.includes(firstLimit));
          gate.open(secondLimit);
          const pub = await live;

          expect(pub.info.viewerLimit).toBe(2);
          await until(() => stoppedIds.length === 1 || first_ === "live");
          await until(() => viewer.list().length === 1 && publisher.list().length === 1);
          expect(viewer.list()[0]!.id).toBe(pub.id);
          expect(publisher.list()[0]!.id).toBe(pub.id);
          expect(stoppedIds).not.toContain(pub.id);
        });
      }

      // The command is held in the middleware while the connection ends, so the
      // call is certainly in flight; nothing here waits for time to pass.
      it("rejects a publish in flight when the connection ends, and publishes on the next one", async (ctx) => {
        ts6(ctx);
        const gate = gated();
        const client = await connectClient("ts-js-stream-reconnect", DEFAULT_CHANNEL, [
          gate.middleware,
        ]);
        extra.push(client);
        const publisher = attach(client);
        const interrupted = publisher.publish({ name: "interrupted", viewerLimit: 1 });
        const rejected = expect(interrupted).rejects.toBeInstanceOf(NotConnectedError);
        await client.disconnect();
        await rejected;
        gate.open(1);
        await client.connect({ signal: AbortSignal.timeout(10_000) });
        await client.view.whenReady({ signal: AbortSignal.timeout(10_000) });
        const pub = await publisher.publish({ name: "after" });
        expect(pub.info.name).toBe("after");
        expect(publisher.list().map((i) => i.id)).toEqual([pub.id]);
      });

      // Not used to attribute anything yet; pins that the reply to
      // requeststreaminfo echoes the number, the empty one included.
      it("echoes the return_code on each reply to concurrent requeststreaminfo", async (ctx) => {
        ts6(ctx);
        const pub = await attach(b).publish({ name: "asked" });
        const replies: Array<Record<string, string>> = [];
        const off = a.on("notification", (n) => {
          if (n.name === "notifystreaminfo") replies.push(n.params);
        });
        try {
          const ask = (clid: number) =>
            a.send({ command: StreamCommandName.RequestStreamInfo, params: [["clid", clid]] });
          await Promise.all([ask(b.clientID), ask(a.clientID), ask(b.clientID)]);
          await until(() => replies.length >= 3);
          const returnCodes = replies.map((r) => r["return_code"]);
          expect(returnCodes.every((rc) => /^\d+$/.test(rc ?? ""))).toBe(true);
          // Each concurrent request receives its own distinct return_code.
          expect(new Set(returnCodes).size).toBe(3);
          expect(replies.filter((r) => r["id"] === pub.id)).toHaveLength(2);
          // The client that streams nothing is answered with a row that names no stream.
          expect(replies.filter((r) => r["id"] === undefined)).toHaveLength(1);
        } finally {
          off();
          await pub.stop().catch(() => {});
        }
      });
    });

    describe("on a server without streams", () => {
      it("refuses publish and watch at once, without sending, and attaches harmlessly", async (ctx) => {
        if (family !== "ts3") strictSkip(ctx, "ts3-only", "no-streams check applies only to TS3");
        const s = attach(a);
        const t0 = Date.now();
        await expect(s.publish({ name: "nope" })).rejects.toBeInstanceOf(StreamsUnsupportedError);
        await expect(
          s.watch({ id: "x", clientId: b.clientID, name: "x", audio: false }),
        ).rejects.toBeInstanceOf(StreamsUnsupportedError);
        expect(Date.now() - t0).toBeLessThan(500);
        expect(s.supported).toBe(false);
        expect(s.list()).toEqual([]);
        // The connection is none the worse.
        expect((await whoAmI(a)).clientID).toBe(a.clientID);
        await sleep(500);
        expect((await whoAmI(b)).clientID).toBe(b.clientID);
      });

      it("names the server it found", async (ctx) => {
        if (family !== "ts3") strictSkip(ctx, "ts3-only", "no-streams check applies only to TS3");
        const error = await attach(a)
          .publish({ name: "nope" })
          .catch((e: unknown) => e);
        expect(error).toMatchObject({ family: "ts3" });
        expect((error as StreamsUnsupportedError).version).toMatch(/^3\./);
        expect((error as StreamsUnsupportedError).extensions).toEqual([]);
      });
    });
  },
);
