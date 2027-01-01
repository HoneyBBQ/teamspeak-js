/**
 * Live tests of the voice client's own features: whispers to channels and
 * groups, the privilege key and meta data given when connecting, a parting
 * message, the connection info exchange and the password checks.
 *
 * Opt-in like the rest of the integration suite: they run only when
 * TEAMSPEAK_ADDR is set, and the ones that rearrange the server (channels,
 * groups, keys) also need the fixture's query endpoint, or they skip. Each
 * test puts back what it changed.
 *
 *   source /tmp/ts3-fixture.env && pnpm vitest run src/client/voice-features.integration.test.ts --reporter=verbose
 */

import { createSocket } from "node:dgram";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Codec,
  GroupType,
  addClientToServerGroup,
  addPrivilegeKey,
  asChannelID,
  asClientID,
  createChannel,
  createChannelGroup,
  createServerGroup,
  deleteChannel,
  deleteChannelGroup,
  deletePrivilegeKey,
  deleteServerGroup,
  getClientConnectionInfo,
  getClientDBIDByUID,
  getServerGroupsByClient,
  listChannels,
  listServerGroups,
  NoDataError,
  listPrivilegeKeys,
  moveClient,
  removeClientFromServerGroup,
  setClientChannelGroup,
  updateClient,
} from "@honeybbq/teamspeak";
import type {
  ChannelID,
  ChannelGroupID,
  ClientDBID,
  ClientID,
  CommandExecutor,
  ServerGroupID,
} from "@honeybbq/teamspeak";
import {
  GroupWhisperScope,
  GroupWhisperType,
  muteClients,
  unmuteClients,
  verifyChannelPassword,
  verifyServerPassword,
  type Client,
  type DatagramSocket,
  type SocketFactory,
} from "@honeybbq/teamspeak/client";
import type { QueryClient } from "@honeybbq/teamspeak/query";
import {
  HAS_ADMIN_QUERY as HAS_ADMIN,
  NO_VOICE as SKIP,
  PASSWORD_CHANNEL,
  PASSWORD_CHANNEL_PASSWORD,
  SERVER_PASSWORD,
  connectVoice,
  nextEvent,
  openAdminQuery,
  pollUntil,
  sleep,
} from "../../helpers/live.js";
import { shouldSkip } from "../../strict-skip.js";

const RUN = Date.now().toString(36).slice(-5);

/** Count the voice frames a client hears from now on. */
function hear(client: Client): { count: () => number; reset: () => void; stop: () => void } {
  let n = 0;
  const stop = client.on("voiceData", () => n++);
  return { count: () => n, reset: () => (n = 0), stop };
}

/**
 * Create a server group. TeamSpeak 6's WebQuery has answered a successful
 * `servergroupadd` with no data once in a while, as it does for `channelcreate`;
 * the group exists then, so it is looked up by name.
 */
async function makeServerGroup(q: CommandExecutor, name: string): Promise<ServerGroupID> {
  try {
    return await createServerGroup(q, name, GroupType.Regular);
  } catch (error) {
    if (!(error instanceof NoDataError)) throw error;
    const found = (await listServerGroups(q)).find((g) => g.name === name);
    if (found === undefined) throw error;
    return found.id;
  }
}

const FRAME = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

/**
 * Send voice frames and wait until `ready()` holds (for positive assertions) or
 * for a short settle window (for negative assertions where 0 frames are expected).
 */
async function sendFrames(
  send: () => void,
  frames = 8,
  options: { ready?: () => boolean; settleMs?: number } = {},
): Promise<void> {
  for (let i = 0; i < frames; i++) {
    send();
    await sleep(20);
  }
  if (options.ready !== undefined) {
    await pollUntil(options.ready, 3_000);
  }
  await sleep(options.settleMs ?? (options.ready !== undefined ? 150 : 350));
}

describe.skipIf(shouldSkip(SKIP, "env-missing", "TEAMSPEAK_ADDR is not set"))(
  "Voice features — live",
  () => {
    let admin: QueryClient | undefined;
    let a: Client; // the sender, in the shared channel
    let b: Client;
    let c: Client;
    const bWire = { sentPackets: 0, receivedBytes: 0 };
    const countingSocket: SocketFactory = (family) => {
      const socket = createSocket(family === 6 ? "udp6" : "udp4");
      socket.on("message", (msg) => {
        bWire.receivedBytes += msg.byteLength;
      });
      const wrapped: DatagramSocket = {
        connect: (port, address, callback) => socket.connect(port, address, callback),
        send: (data, callback) => {
          bWire.sentPackets++;
          socket.send(data, callback);
        },
        close: () => socket.close(),
        on: (event: string, listener: never) => socket.on(event, listener),
        once: (_event, listener) => socket.once("error", listener),
        off: (_event, listener) => socket.off("error", listener),
        address: () => socket.address(),
      };
      return wrapped;
    };
    const clients: Client[] = [];
    let home: ChannelID;
    let roomX: ChannelID | undefined;
    let roomY: ChannelID | undefined;

    const adminExec = (): QueryClient => admin!;
    const idOf = (client: Client): ClientID => asClientID(client.clientID);
    const dbidOf = async (client: Client): Promise<ClientDBID> =>
      getClientDBIDByUID(adminExec(), client.uid);

    beforeAll(async () => {
      if (HAS_ADMIN) {
        admin = await openAdminQuery(`ts-js-vf-admin-${RUN}`);
        roomX = await createChannel(admin, { name: `vf-x-${RUN}`, isPermanent: true });
        roomY = await createChannel(admin, { name: `vf-y-${RUN}`, isPermanent: true });
      }
      a = await connectVoice(`ts-js-vfa-${RUN}`);
      b = await connectVoice(`ts-js-vfb-${RUN}`, { socketFactory: countingSocket });
      c = await connectVoice(`ts-js-vfc-${RUN}`);
      clients.push(a, b, c);
      home = a.channelID;
    }, 90_000);

    afterAll(async () => {
      for (const client of clients) await client.disconnect().catch(() => {});
      if (admin) {
        if (roomX !== undefined) await deleteChannel(admin, roomX, { force: true }).catch(() => {});
        if (roomY !== undefined) await deleteChannel(admin, roomY, { force: true }).catch(() => {});
      }
      await admin?.disconnect().catch(() => {});
    }, 30_000);

    /**
     * Place b in roomX and c in roomY, with a left in the shared channel so
     * nothing a whispers can reach them by ordinary channel routing; move both
     * back afterwards.
     */
    async function withRooms(
      run: (rooms: { x: ChannelID; y: ChannelID }) => Promise<void>,
    ): Promise<void> {
      const q = adminExec();
      const x = roomX!;
      const y = roomY!;
      try {
        await moveClient(q, idOf(b), x);
        await moveClient(q, idOf(c), y);
        await pollUntil(() => b.channelID === x && c.channelID === y, 5_000);
        await run({ x, y });
      } finally {
        await moveClient(q, idOf(b), home).catch(() => {});
        await moveClient(q, idOf(c), home).catch(() => {});
        await pollUntil(() => b.channelID === home && c.channelID === home, 5_000);
      }
    }

    // voiceData does not say whether a frame was a whisper, so these tests read
    // the reception alone: the sender sits in a channel none of the listeners is
    // in, which rules ordinary channel voice out.

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "sendWhisper to a channel — its member hears it, a client elsewhere does not (needs a query endpoint)",
      async () => {
        await withRooms(async ({ x }) => {
          const hb = hear(b);
          const hc = hear(c);
          await sendFrames(() => a.sendWhisper(FRAME, { channels: [x] }, Codec.OpusVoice), 8, {
            ready: () => hb.count() > 0,
          });
          hb.stop();
          hc.stop();
          console.log("channel whisper: b", hb.count(), "c", hc.count());
          expect(hb.count()).toBeGreaterThan(0);
          expect(hc.count()).toBe(0);
        });
      },
      45_000,
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "sendWhisper to channels and clients together reaches both (needs a query endpoint)",
      async () => {
        await withRooms(async ({ x }) => {
          const hb = hear(b);
          const hc = hear(c);
          await sendFrames(
            () => a.sendWhisper(FRAME, { channels: [x], clients: [idOf(c)] }, Codec.OpusVoice),
            8,
            { ready: () => hb.count() > 0 && hc.count() > 0, settleMs: 0 },
          );
          hb.stop();
          hc.stop();
          console.log("channel + client whisper: b", hb.count(), "c", hc.count());
          expect(hb.count()).toBeGreaterThan(0);
          expect(hc.count()).toBeGreaterThan(0);
        });
      },
      45_000,
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "sendGroupWhisper to a server group — a member hears it, a non-member does not (needs a query endpoint)",
      async () => {
        const q = adminExec();
        await withRooms(async () => {
          const group: ServerGroupID = await createServerGroup(
            q,
            `vf-sg-${RUN}`,
            GroupType.Regular,
          );
          const bDB = await dbidOf(b);
          try {
            await addClientToServerGroup(q, group, bDB);
            const hb = hear(b);
            const hc = hear(c);
            await sendFrames(
              () =>
                a.sendGroupWhisper(
                  FRAME,
                  {
                    type: GroupWhisperType.ServerGroup,
                    scope: GroupWhisperScope.AllChannels,
                    group,
                  },
                  Codec.OpusVoice,
                ),
              8,
              { ready: () => hb.count() > 0 },
            );
            hb.stop();
            hc.stop();
            console.log("server group whisper: member", hb.count(), "non-member", hc.count());
            expect(hb.count()).toBeGreaterThan(0);
            expect(hc.count()).toBe(0);
          } finally {
            await removeClientFromServerGroup(q, group, bDB).catch(() => {});
            await deleteServerGroup(q, group, { force: true }).catch(() => {});
          }
        });
      },
      60_000,
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "sendGroupWhisper to a channel group — a holder hears it, another client does not (needs a query endpoint)",
      async () => {
        const q = adminExec();
        await withRooms(async ({ x }) => {
          const group: ChannelGroupID = await createChannelGroup(
            q,
            `vf-cg-${RUN}`,
            GroupType.Regular,
          );
          const bDB = await dbidOf(b);
          try {
            await setClientChannelGroup(q, group, x, bDB);
            await sleep(200);
            const hb = hear(b);
            const hc = hear(c);
            await sendFrames(
              () =>
                a.sendGroupWhisper(
                  FRAME,
                  {
                    type: GroupWhisperType.ChannelGroup,
                    scope: GroupWhisperScope.AllChannels,
                    group,
                  },
                  Codec.OpusVoice,
                ),
              8,
              { ready: () => hb.count() > 0 },
            );
            hb.stop();
            hc.stop();
            console.log("channel group whisper: holder", hb.count(), "other", hc.count());
            expect(hb.count()).toBeGreaterThan(0);
            expect(hc.count()).toBe(0);
          } finally {
            await deleteChannelGroup(q, group, { force: true }).catch(() => {});
          }
        });
      },
      60_000,
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "sendGroupWhisper to every client — both hear it; scope CurrentChannel reaches only the sender's channel (needs a query endpoint)",
      async () => {
        await withRooms(async () => {
          const hb = hear(b);
          const hc = hear(c);
          await sendFrames(
            () =>
              a.sendGroupWhisper(
                FRAME,
                { type: GroupWhisperType.AllClients, scope: GroupWhisperScope.AllChannels },
                Codec.OpusVoice,
              ),
            8,
            { ready: () => hb.count() > 0 && hc.count() > 0, settleMs: 0 },
          );
          console.log("all clients, all channels: b", hb.count(), "c", hc.count());
          expect(hb.count()).toBeGreaterThan(0);
          expect(hc.count()).toBeGreaterThan(0);

          hb.reset();
          hc.reset();
          await sendFrames(() =>
            a.sendGroupWhisper(
              FRAME,
              { type: GroupWhisperType.AllClients, scope: GroupWhisperScope.CurrentChannel },
              Codec.OpusVoice,
            ),
          );
          hb.stop();
          hc.stop();
          console.log("all clients, current channel: b", hb.count(), "c", hc.count());
          expect(hb.count()).toBe(0);
          expect(hc.count()).toBe(0);
        });
      },
      60_000,
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "privilegeKey — a fresh client joins with the key's group and the key is spent (needs a query endpoint)",
      async () => {
        const q = adminExec();
        const group = await makeServerGroup(q, `vf-key-${RUN}`);
        let token: string | undefined;
        let joiner: Client | undefined;
        try {
          token = await addPrivilegeKey(q, { serverGroupID: group, description: `vf-${RUN}` });
          expect((await listPrivilegeKeys(q)).some((k) => k.token === token)).toBe(true);
          joiner = await connectVoice(`ts-js-vfk-${RUN}`, { privilegeKey: token });
          const dbid = await dbidOf(joiner);
          const groups = await getServerGroupsByClient(q, dbid);
          console.log(
            "joiner groups:",
            groups.map((g) => g.name),
          );
          expect(groups.map((g) => g.id)).toContain(group);
          expect((await listPrivilegeKeys(q)).some((k) => k.token === token)).toBe(false);
          token = undefined;
        } finally {
          await joiner?.disconnect().catch(() => {});
          if (token !== undefined) await deletePrivilegeKey(q, token).catch(() => {});
          await deleteServerGroup(q, group, { force: true }).catch(() => {});
        }
      },
      45_000,
    );

    describe("a client that joins with meta data and leaves with a message", () => {
      let e: Client | undefined;
      let eID: ClientID;

      beforeAll(async () => {
        const entered = nextEvent(a, "clientEnter", (ev) => ev.nickname.startsWith("ts-js-vfe-"));
        e = await connectVoice(`ts-js-vfe-${RUN}`, { metaData: `joined-${RUN}` });
        eID = idOf(e);
        await entered.catch(() => undefined);
      }, 30_000);

      afterAll(async () => {
        await e?.disconnect().catch(() => {});
      });

      it("metaData — a bystander has what the client joined with", () => {
        const seen = a.view.client(eID);
        console.log("metaData on enter:", seen?.metaData);
        expect(seen?.metaData).toBe(`joined-${RUN}`);
      });

      it("updateClient metaData — a bystander's clientUpdated carries it", async () => {
        const changed = nextEvent(
          a,
          "clientUpdated",
          (ev) => ev.clientID === eID && "metaData" in ev.changes,
        );
        await updateClient(e!, { metaData: `changed-${RUN}` });
        const event = await changed;
        expect(event.changes.metaData).toBe(`changed-${RUN}`);
        expect(a.view.client(eID)?.metaData).toBe(`changed-${RUN}`);
      }, 20_000);

      it("disconnect reasonMessage — a bystander's clientLeave carries it", async () => {
        const left = nextEvent(a, "clientLeave", (ev) => ev.clientID === eID);
        await e!.disconnect({ reasonMessage: `back soon ${RUN}` });
        const event = await left;
        console.log("clientLeave:", event.reason, JSON.stringify(event.reasonMessage));
        expect(event.reasonMessage).toBe(`back soon ${RUN}`);
      }, 20_000);
    });

    it("connection info — a client answers the request with its own figures, and another reads them", async () => {
      // The keepalive round trip is measured once a pong has come back.
      await pollUntil(() => b.roundTrip !== undefined, 12_000, 100);
      const own = b.roundTrip;
      console.log("b's own round trip:", own);
      expect(own).toBeDefined();

      // The first ask makes the server ask b; b answers; poll until it arrives.
      await getClientConnectionInfo(a, idOf(b));
      const info = await vi.waitFor(
        async () => {
          const current = await getClientConnectionInfo(a, idOf(b));
          expect(current.pingMs).toBeGreaterThan(0);
          expect(current.sent.control.packets).toBeGreaterThan(0);
          return current;
        },
        { timeout: 5_000, interval: 100 },
      );
      console.log("b's info as read by a:", JSON.stringify(info));
      expect(info.id).toBe(idOf(b));
      expect(info.pingMs).toBeGreaterThan(0);
      expect(info.pingMs).toBeLessThan(500);
      expect(info.sent.control.packets).toBeGreaterThan(0);
      expect(info.sent.control.packets).toBeLessThanOrEqual(bWire.sentPackets);
      expect(info.received.control.bytes).toBeGreaterThan(0);
      expect(info.received.control.bytes).toBeLessThanOrEqual(bWire.receivedBytes);
      expect(info.sent.keepalive.packets).toBeGreaterThan(0);
      expect(info.connectedTimeMs).toBeGreaterThan(0);
      expect(info.ip).toBeTypeOf("string");
      expect(info.port).toBeGreaterThan(0);
    }, 45_000);

    it("muteClients — the server stops sending the muted client's voice to the muter alone, until unmuteClients", async () => {
      const heardByA = hear(a);
      const heardByB = hear(b);
      const heardByC = hear(c);
      try {
        // Positive control: without it, a silent listener proves nothing.
        await sendFrames(() => b.sendVoice(FRAME, Codec.OpusVoice), 12, {
          ready: () => heardByA.count() > 0 && heardByC.count() > 0,
          settleMs: 0,
        });
        console.log("before mute: a", heardByA.count(), "c", heardByC.count());
        expect(heardByA.count()).toBeGreaterThan(0);
        expect(heardByC.count()).toBeGreaterThan(0);

        await muteClients(a, [idOf(b)]);
        heardByA.reset();
        heardByC.reset();
        // Unmuted bystander c acts as the positive relay barrier while verifying a stays silent.
        await sendFrames(() => b.sendVoice(FRAME, Codec.OpusVoice), 12, {
          ready: () => heardByC.count() >= 5,
          settleMs: 150,
        });
        console.log("muted: a", heardByA.count(), "c", heardByC.count());
        expect(heardByA.count()).toBe(0);
        expect(heardByC.count()).toBeGreaterThan(0);

        await unmuteClients(a, [idOf(b)]);
        heardByA.reset();
        await sendFrames(() => b.sendVoice(FRAME, Codec.OpusVoice), 12, {
          ready: () => heardByA.count() > 0,
          settleMs: 0,
        });
        console.log("unmuted: a", heardByA.count());
        expect(heardByA.count()).toBeGreaterThan(0);

        // Several clients in one command: b and c prove relay to each other while a hears neither.
        await muteClients(a, [idOf(b), idOf(c)]);
        heardByA.reset();
        heardByB.reset();
        heardByC.reset();
        await sendFrames(() => b.sendVoice(FRAME, Codec.OpusVoice), 10, {
          ready: () => heardByC.count() >= 3,
          settleMs: 100,
        });
        await sendFrames(() => c.sendVoice(FRAME, Codec.OpusVoice), 10, {
          ready: () => heardByB.count() >= 3,
          settleMs: 150,
        });
        console.log(
          "both muted: a",
          heardByA.count(),
          "b",
          heardByB.count(),
          "c",
          heardByC.count(),
        );
        expect(heardByA.count()).toBe(0);
        expect(heardByB.count()).toBeGreaterThan(0);
        expect(heardByC.count()).toBeGreaterThan(0);
      } finally {
        await unmuteClients(a, [idOf(b), idOf(c)]).catch(() => {});
        heardByA.stop();
        heardByB.stop();
        heardByC.stop();
      }
    }, 60_000);

    it("sendVoice with an empty frame — a listener gets the end of speech as a voiceData event with empty data", async () => {
      const lengths: number[] = [];
      const stop = c.on("voiceData", (e) => {
        if (e.clientID === idOf(b)) lengths.push(e.data.length);
      });
      try {
        for (let i = 0; i < 5; i++) {
          b.sendVoice(FRAME, Codec.OpusVoice);
          await sleep(20);
        }
        b.sendVoice(new Uint8Array(0), Codec.OpusVoice);
        await pollUntil(() => lengths.length >= 6, 3_000);
        await sleep(80);
        expect(lengths).toEqual([8, 8, 8, 8, 8, 0]);
      } finally {
        stop();
      }
    }, 30_000);

    it.skipIf(
      shouldSkip(SERVER_PASSWORD === "", "env-missing", "TEAMSPEAK_SERVER_PASSWORD is not set"),
    )("verifyServerPassword — true for the password, false for another", async () => {
      expect(await verifyServerPassword(a, SERVER_PASSWORD)).toBe(true);
      expect(await verifyServerPassword(a, `${SERVER_PASSWORD}-wrong`)).toBe(false);
    });

    it.skipIf(
      shouldSkip(
        PASSWORD_CHANNEL === "" || PASSWORD_CHANNEL_PASSWORD === "",
        "env-missing",
        "TEAMSPEAK_PASSWORD_CHANNEL is not set",
      ),
    )(
      "verifyChannelPassword — true for the password, false for another, an unknown channel throws",
      async () => {
        const secret = (await listChannels(a)).find((ch) => ch.name === PASSWORD_CHANNEL)!;
        expect(await verifyChannelPassword(a, secret.id, PASSWORD_CHANNEL_PASSWORD)).toBe(true);
        expect(await verifyChannelPassword(a, secret.id, "not-the-password")).toBe(false);
        await expect(verifyChannelPassword(a, asChannelID(999_999n), "x")).rejects.toMatchObject({
          code: 768,
        });
        // The check does not move the client.
        expect(a.channelID).toBe(home);
      },
    );

    it.skipIf(shouldSkip(!HAS_ADMIN, "env-missing", "query admin endpoint is not provisioned"))(
      "createChannel — finds the channel by name and parent when the answer has no data (needs a query endpoint)",
      async () => {
        const q = adminExec();
        // The server really creates the channel; the answer is emptied on the way back.
        const forgetful: CommandExecutor = {
          send: async (request, options) => {
            const rows = await q.send(request, options);
            return request.command === "channelcreate" ? [] : rows;
          },
        };
        const name = `vf-lost-${RUN}`;
        const parent = await createChannel(q, { name: `vf-parent-${RUN}`, isPermanent: true });
        let found: ChannelID | undefined;
        try {
          found = await createChannel(forgetful, { name, parentID: parent, isPermanent: true });
          const listed = (await listChannels(q)).find((ch) => ch.name === name);
          console.log("recovered channel id:", found, "listed:", listed?.id);
          expect(found).toBe(listed?.id);
          expect(listed?.parentID).toBe(parent);
        } finally {
          if (found !== undefined) await deleteChannel(q, found, { force: true }).catch(() => {});
          await deleteChannel(q, parent, { force: true }).catch(() => {});
        }
      },
      30_000,
    );
  },
);
