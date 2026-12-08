/**
 * Live connects over a socket that loses datagrams the handshake depends on.
 *
 * Opt-in like the rest of the integration suite: they run only when
 * TEAMSPEAK_ADDR is set.
 *
 *   source ~/.cache/tslive/ts3.env && pnpm vitest run --project integration test/seam/live/client/transport-loss.integration.test.ts
 */

import { createSocket } from "node:dgram";
import { describe, expect, it } from "vitest";
import {
  Client,
  generateIdentitySync,
  type DatagramSocket,
  type SocketFactory,
} from "@honeybbq/teamspeak/client";
import { shouldSkip } from "../../strict-skip.js";

const ADDR = process.env["TEAMSPEAK_ADDR"];
const SERVER_PASSWORD = process.env["TEAMSPEAK_SERVER_PASSWORD"] ?? "";

/** Byte offsets in a client datagram: 8-byte MAC, 2-byte packet id, 2-byte client id, 1-byte type. */
const PACKET_ID_OFFSET = 8;
const TYPE_BYTE = 12;
const COMMAND = 2;

interface DropStats {
  count: number;
  droppedPacketID: number | undefined;
  retransmissions: number;
}

/** A UDP socket factory that drops the first Command datagram the client sends: clientek. */
function dropFirstCommand(stats: DropStats): SocketFactory {
  return (family) => {
    const socket = createSocket(family === 6 ? "udp6" : "udp4");
    const wrapped: DatagramSocket = {
      connect: (port, address, callback) => socket.connect(port, address, callback),
      send: (data, callback) => {
        if ((data[TYPE_BYTE]! & 0x0f) === COMMAND) {
          const packetID = (data[PACKET_ID_OFFSET]! << 8) | data[PACKET_ID_OFFSET + 1]!;
          if (stats.count === 0) {
            stats.count++;
            stats.droppedPacketID = packetID;
            callback(null);
            return;
          }
          if (packetID === stats.droppedPacketID) {
            stats.retransmissions++;
          }
        }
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
}

describe.skipIf(shouldSkip(!ADDR, "env-missing", "TEAMSPEAK_ADDR is not set"))(
  "Integration: a lost clientek",
  () => {
    it("connects when the first clientek datagram is lost", async () => {
      const stats: DropStats = { count: 0, droppedPacketID: undefined, retransmissions: 0 };
      const client = new Client(generateIdentitySync(8), ADDR!, "LossBot", {
        serverPassword: SERVER_PASSWORD,
        socketFactory: dropFirstCommand(stats),
      });
      try {
        await client.connect({ signal: AbortSignal.timeout(20_000) });
        expect(stats.count).toBe(1);
        expect(client.status).toBe("connected");
        expect(stats.retransmissions).toBeGreaterThan(0);
      } finally {
        await client.disconnect({ signal: AbortSignal.timeout(5_000) }).catch(() => {});
      }
    }, 30_000);
  },
);
