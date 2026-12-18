/**
 * Live tests of what the server relays: a speaker's own state (away,
 * input-muted, no input hardware), a listener's (output-muted), talk power
 * (which a whisper does not need and a priority speaker does not get), and
 * subscriptions, which show a channel's clients but not its voice, come with
 * joining a channel and stay after leaving it. The documentation of
 * `sendVoice`, `sendWhisper`, `updateClient` and the subscription functions
 * rests on these.
 *
 * Opt-in like the rest of the integration suite: they run only when
 * TEAMSPEAK_ADDR is set, and the ones that need an administrator only when the
 * fixture's query login is set too.
 *
 *   source /tmp/ts3-fixture.env && pnpm vitest run --project integration src/client/voice-relay.integration.test.ts
 */

import { createSocket } from "node:dgram";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Codec,
  addClientPermission,
  createChannel,
  deleteChannel,
  deleteClientPermission,
  editClient,
  getClientDBIDByUID,
  listChannels,
  moveClient,
  permissionByName,
  updateClient,
} from "@honeybbq/teamspeak";
import type { ChannelID, ClientUpdateOptions } from "@honeybbq/teamspeak";
import {
  GroupWhisperScope,
  GroupWhisperType,
  MAX_VOICE_FRAME_SIZE,
  subscribeChannel,
  unsubscribeChannel,
  type Client,
  type DatagramSocket,
} from "@honeybbq/teamspeak/client";
import type { QueryClient } from "@honeybbq/teamspeak/query";
import {
  HAS_ADMIN_QUERY as HAS_ADMIN,
  NO_VOICE,
  PASSWORD_CHANNEL,
  PASSWORD_CHANNEL_PASSWORD,
  connectVoice,
  openAdminQuery,
  pollUntil,
  sleep,
} from "../../helpers/live.js";
import { shouldSkip } from "../../strict-skip.js";

const RUN = Date.now().toString(36).slice(-5);
const FRAME = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const NEGATIVE_FRAMES = 10;
const POSITIVE_MAX_FRAMES = 20;

describe.skipIf(shouldSkip(NO_VOICE, "env-missing", "TEAMSPEAK_ADDR is not set"))(
  "what the server relays — live",
  () => {
    let s: Client; // the speaker
    let l: Client; // the listener
    let admin: QueryClient | undefined;
    const made: ChannelID[] = [];

    beforeAll(async () => {
      s = await connectVoice(`ts-js-rls-${RUN}`);
      l = await connectVoice(`ts-js-rll-${RUN}`);
      if (HAS_ADMIN) {
        admin = await openAdminQuery("ts-js-relay-admin");
      }
    }, 60_000);

    afterAll(async () => {
      for (const client of [s, l]) await client.disconnect().catch(() => {});
      if (admin)
        for (const cid of made) await deleteChannel(admin, cid, { force: true }).catch(() => {});
      await admin?.disconnect().catch(() => {});
    }, 30_000);

    /** A channel of this run, deleted after the tests. */
    async function scratchChannel(name: string, neededTalkPower?: number): Promise<ChannelID> {
      const cid = await createChannel(admin!, {
        name: `ts-js-rl-${name}-${RUN}`,
        isPermanent: true,
        neededTalkPower,
      });
      made.push(cid);
      return cid;
    }

    /** Whether event `name` fires on `who` while `run` runs and for 500 ms after. */
    async function fires(
      who: Client,
      name: "channelSubscribed" | "channelUnsubscribed",
      cid: ChannelID,
      run: () => Promise<unknown>,
    ): Promise<boolean> {
      let seen = false;
      const stop = who.on(name, (e) => {
        if (e.channelID === cid) seen = true;
      });
      try {
        await run();
        await sleep(250);
        return seen;
      } finally {
        stop();
      }
    }

    /** Negative check: send NEGATIVE_FRAMES frames and wait briefly to ensure none leak through. */
    async function heard(whisper = false): Promise<number> {
      let count = 0;
      const stop = l.on("voiceData", (e) => {
        if (e.clientID === s.clientID && e.whisper === whisper) count++;
      });
      try {
        for (let i = 0; i < NEGATIVE_FRAMES; i++) {
          if (whisper) s.sendWhisper(FRAME, { clients: [l.clientID] }, Codec.OpusVoice);
          else s.sendVoice(FRAME, Codec.OpusVoice);
          await sleep(15);
        }
        await sleep(200);
        return count;
      } finally {
        stop();
      }
    }

    /**
     * Positive check: stops sending as soon as at least one matching frame
     * reaches l, with up to three tries when a state change takes a moment to
     * reach the server's relay.
     */
    async function heardSome(whisper = false): Promise<number> {
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (attempt > 1) await sleep(250);
        let count = 0;
        const stop = l.on("voiceData", (e) => {
          if (e.clientID === s.clientID && e.whisper === whisper) count++;
        });
        try {
          for (let i = 0; i < POSITIVE_MAX_FRAMES; i++) {
            if (count > 0) break;
            if (whisper) s.sendWhisper(FRAME, { clients: [l.clientID] }, Codec.OpusVoice);
            else s.sendVoice(FRAME, Codec.OpusVoice);
            await sleep(20);
          }
          if (count === 0) await pollUntil(() => count > 0, 300);
          if (count > 0) return count;
        } finally {
          stop();
        }
      }
      return 0;
    }

    /** Set some of who's state, run `check` while active, and set it back. */
    async function withState<T>(
      who: Client,
      on: ClientUpdateOptions,
      off: ClientUpdateOptions,
      check: () => Promise<T>,
    ): Promise<T> {
      const peer = who === s ? l : s;
      const waitPeerUpdate = async (apply: () => Promise<unknown>): Promise<void> => {
        let seen = false;
        const stop = peer.on("clientUpdated", (e) => {
          if (e.clientID === who.clientID) seen = true;
        });
        try {
          await apply();
          await pollUntil(() => seen, 200);
        } finally {
          stop();
        }
      };
      await waitPeerUpdate(() => updateClient(who, on));
      try {
        return await check();
      } finally {
        await waitPeerUpdate(() => updateClient(who, off));
      }
    }

    it("relays voice and whispers in the channel by default", async () => {
      expect(await heardSome()).toBeGreaterThan(0);
      expect(await heardSome(true)).toBeGreaterThan(0);
    }, 20_000);

    it("relays nothing from a speaker that is away, input-muted or without input hardware", async () => {
      for (const [on, off] of [
        [{ isAway: true }, { isAway: false }],
        [{ isInputMuted: true }, { isInputMuted: false }],
        [{ hasInputHardware: false }, { hasInputHardware: true }],
      ] as const) {
        await withState(s, on, off, async () => {
          expect(await heard(false), JSON.stringify(on)).toBe(0);
          expect(await heard(true), `whisper ${JSON.stringify(on)}`).toBe(0);
        });
        expect(await heardSome(), `after ${JSON.stringify(off)}`).toBeGreaterThan(0);
      }
    }, 60_000);

    it("sends nothing to a listener that is output-muted or without output hardware, but does to one away", async () => {
      for (const [on, off] of [
        [{ isOutputMuted: true }, { isOutputMuted: false }],
        [{ hasOutputHardware: false }, { hasOutputHardware: true }],
      ] as const) {
        await withState(l, on, off, async () => {
          expect(await heard(false), JSON.stringify(on)).toBe(0);
          expect(await heard(true), `whisper ${JSON.stringify(on)}`).toBe(0);
        });
      }
      await withState(l, { isAway: true }, { isAway: false }, async () => {
        expect(await heardSome(), "listener away").toBeGreaterThan(0);
      });
    }, 60_000);

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "needs talk power for channel voice, not for a whisper, and a priority speaker gets none",
      async () => {
        const home = s.channelID;
        const quiet = await scratchChannel("tp", 50);
        await moveClient(s, s.clientID, quiet);
        await moveClient(l, l.clientID, quiet);
        const dbid = await getClientDBIDByUID(admin!, s.uid);
        try {
          expect(await heard(), "talk power 0 of 50").toBe(0);
          expect(await heardSome(true), "whisper with talk power 0 of 50").toBeGreaterThan(0);

          await addClientPermission(
            admin!,
            dbid,
            permissionByName("b_client_is_priority_speaker"),
            1,
          );
          await sleep(300);
          try {
            expect(await heard(), "priority speaker, talk power 0 of 50").toBe(0);
          } finally {
            await deleteClientPermission(
              admin!,
              dbid,
              permissionByName("b_client_is_priority_speaker"),
            );
          }

          await editClient(admin!, s.clientID, { isTalker: true });
          await sleep(300);
          try {
            expect(await heardSome(), "talker, talk power 0 of 50").toBeGreaterThan(0);
          } finally {
            await editClient(admin!, s.clientID, { isTalker: false });
          }
        } finally {
          await moveClient(s, s.clientID, home);
          await moveClient(l, l.clientID, home);
        }
      },
      60_000,
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "subscribes to a channel joined without saying so, and keeps it after leaving",
      async () => {
        const home = l.channelID;
        const room = await scratchChannel("join");
        const b = await connectVoice(`ts-js-rlb-${RUN}`);
        try {
          await moveClient(b, b.clientID, room);
          await pollUntil(() => !l.view.clients.has(b.clientID), 2_000);
          expect(l.view.clients.has(b.clientID), "before joining").toBe(false);

          const announced = await fires(l, "channelSubscribed", room, () =>
            moveClient(l, l.clientID, room),
          );
          expect(l.view.clients.has(b.clientID), "after joining").toBe(true);
          expect(announced, "channelSubscribed on joining").toBe(false);

          await moveClient(l, l.clientID, home);
          await pollUntil(() => l.channelID === home, 2_000);
          await sleep(150);
          expect(l.view.clients.has(b.clientID), "after leaving").toBe(true);
          let updates = 0;
          const stop = l.on("clientUpdated", (e) => {
            if (e.clientID === b.clientID) updates++;
          });
          try {
            await updateClient(b, { isAway: true });
            await updateClient(b, { isAway: false });
            await pollUntil(() => updates > 0, 2_000);
          } finally {
            stop();
          }
          expect(updates, "updates of a client in the channel left").toBeGreaterThan(0);
        } finally {
          await unsubscribeChannel(l, room).catch(() => {});
          await b.disconnect().catch(() => {});
        }
      },
      60_000,
    );

    it("does nothing when told to unsubscribe from the channel the client is in", async () => {
      const here = l.channelID;
      expect(s.channelID).toBe(here);
      const announced = await fires(l, "channelUnsubscribed", here, () =>
        unsubscribeChannel(l, here),
      );
      expect(announced).toBe(false);
      expect(l.view.clients.has(s.clientID)).toBe(true);
      expect(await heardSome()).toBeGreaterThan(0);
    }, 20_000);

    it.skipIf(
      shouldSkip(
        PASSWORD_CHANNEL === "" || PASSWORD_CHANNEL_PASSWORD === "",
        "env-missing",
        "TEAMSPEAK_PASSWORD_CHANNEL is not set",
      ),
    )(
      "shows a subscribed channel's clients, but not their voice",
      async () => {
        const home = l.channelID;
        const target = (await listChannels(s)).find((c) => c.name === PASSWORD_CHANNEL);
        expect(target).toBeDefined();
        await moveClient(s, s.clientID, target!.id, { password: PASSWORD_CHANNEL_PASSWORD });
        try {
          await subscribeChannel(l, target!.id);
          await pollUntil(() => l.view.clients.has(s.clientID), 2_000);
          expect(l.view.clients.has(s.clientID)).toBe(true);
          expect(await heard()).toBe(0);
        } finally {
          await unsubscribeChannel(l, target!.id).catch(() => {});
          await moveClient(s, s.clientID, home);
        }
      },
      30_000,
    );

    it("relays 484-byte voice frames and 600-byte whispers, while the server drops a 485-byte voice frame", async () => {
      async function heardSomeOfLength(
        size: number,
        send: () => void,
        whisper: boolean,
        fromID = s.clientID,
      ): Promise<number> {
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (attempt > 1) await sleep(250);
          let count = 0;
          const stop = l.on("voiceData", (e) => {
            if (e.clientID === fromID && e.whisper === whisper && e.data.length === size) count++;
          });
          try {
            for (let i = 0; i < POSITIVE_MAX_FRAMES; i++) {
              if (count > 0) break;
              send();
              await sleep(20);
            }
            if (!whisper) s.sendVoice(new Uint8Array(0), Codec.OpusMusic);
            if (count === 0) await pollUntil(() => count > 0, 300);
            if (count > 0) return count;
          } finally {
            stop();
          }
        }
        return 0;
      }

      const maxFrame = new Uint8Array(MAX_VOICE_FRAME_SIZE).fill(0x5a);
      expect(
        await heardSomeOfLength(
          MAX_VOICE_FRAME_SIZE,
          () => s.sendVoice(maxFrame, Codec.OpusMusic),
          false,
        ),
        "484-byte voice frame",
      ).toBeGreaterThan(0);

      expect(() => s.sendVoice(new Uint8Array(MAX_VOICE_FRAME_SIZE + 1), Codec.OpusMusic)).toThrow(
        RangeError,
      );

      // Bypass the SDK's guard through socketFactory: append 1 byte to outgoing
      // 500-byte Voice datagrams (type nibble 0, unencrypted under the fixed fake
      // tag) so a valid 501-byte packet carrying a 485-byte frame reaches the server.
      let padVoice = false;
      let paddedSent = 0;
      const padded = await connectVoice(`ts-js-rlp-${RUN}`, {
        socketFactory: (family) => {
          const raw = createSocket(family === 6 ? "udp6" : "udp4");
          const wrapped: DatagramSocket = {
            connect: (port, address, cb) => raw.connect(port, address, cb),
            send: (data, cb) => {
              if (padVoice && data.length === 500 && (data[12]! & 0x0f) === 0) {
                const bigger = new Uint8Array(501);
                bigger.set(data);
                bigger[500] = 0x5a;
                paddedSent++;
                raw.send(bigger, cb);
                return;
              }
              raw.send(data, cb);
            },
            close: () => raw.close(),
            on: raw.on.bind(raw),
            once: raw.once.bind(raw),
            off: raw.off.bind(raw),
            address: () => raw.address(),
          };
          return wrapped;
        },
      });
      try {
        // Measure once, no retry: 0 frames is the expected server behaviour.
        padVoice = true;
        let droppedHeard = 0;
        const stop = l.on("voiceData", (e) => {
          if (e.clientID === padded.clientID && e.data.length > 0) droppedHeard++;
        });
        try {
          for (let i = 0; i < NEGATIVE_FRAMES; i++) {
            padded.sendVoice(maxFrame, Codec.OpusMusic);
            await sleep(15);
          }
          padVoice = false;
          padded.sendVoice(new Uint8Array(0), Codec.OpusMusic);
          await sleep(250);
        } finally {
          padVoice = false;
          stop();
        }
        expect(paddedSent, "501-byte voice datagrams sent").toBe(NEGATIVE_FRAMES);
        expect(droppedHeard, "485-byte voice frame sent on the wire").toBe(0);
      } finally {
        await padded.disconnect().catch(() => {});
      }

      const bigWhisper = new Uint8Array(600).fill(0x5a);
      expect(
        await heardSomeOfLength(
          600,
          () => s.sendWhisper(bigWhisper, { clients: [l.clientID] }, Codec.OpusMusic),
          true,
        ),
        "600-byte direct whisper",
      ).toBeGreaterThan(0);
      expect(
        await heardSomeOfLength(
          600,
          () =>
            s.sendGroupWhisper(
              bigWhisper,
              { type: GroupWhisperType.AllClients, scope: GroupWhisperScope.AllChannels },
              Codec.OpusMusic,
            ),
          true,
        ),
        "600-byte group whisper",
      ).toBeGreaterThan(0);
    }, 60_000);
  },
);
