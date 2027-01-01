import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import type { Logger } from "@honeybbq/teamspeak";
import { Client, clientInternals } from "./client.js";
import { generateIdentitySync } from "./crypto/identity.js";
import {
  type Deferred,
  type FakeSocket,
  deferred,
  fakeSocketFactory,
  sessionPacket,
} from "./testing/fake-server.js";

const identity = generateIdentitySync(0);
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

/** A reconnecting client on fake sockets, with what it logged. */
function reconnectingClient(
  delayMs = 1_000,
  shouldRetry?: (error: Error | undefined, attempt: number) => boolean,
): {
  client: Client;
  sockets: FakeSocket[];
  logs: string[];
  nextSocket: (index?: number) => Promise<FakeSocket>;
  waitForLog: (predicate: (msg: string) => boolean) => Promise<void>;
} {
  const { sockets, socketFactory, nextSocket } = fakeSocketFactory();
  const logs: string[] = [];
  const logWaiters: Array<{ predicate: (msg: string) => boolean; gate: Deferred }> = [];
  const record = (msg: string): void => {
    logs.push(msg);
    for (let i = logWaiters.length - 1; i >= 0; i--) {
      if (logWaiters[i]!.predicate(msg)) {
        logWaiters[i]!.gate.resolve();
        logWaiters.splice(i, 1);
      }
    }
  };
  const waitForLog = (predicate: (msg: string) => boolean): Promise<void> => {
    if (logs.some(predicate)) return Promise.resolve();
    const gate = deferred();
    logWaiters.push({ predicate, gate });
    return gate.promise;
  };
  const logger: Logger = {
    debug() {},
    info: record,
    warn: record,
    error: record,
  };
  const client = new Client(identity, "127.0.0.1:9987", "Bot", {
    logger,
    socketFactory,
    reconnect: {
      backoff: { initialDelayMs: delayMs, maxDelayMs: delayMs, jitter: 0 },
      shouldRetry,
    },
  });
  return { client, sockets, logs, nextSocket, waitForLog };
}

/** Complete the handshake on `socket`, with `extra` lines in the same datagram. */
function finishHandshake(client: Client, socket: FakeSocket, extra = ""): void {
  const crypt = clientInternals(client).crypt;
  crypt.setSharedSecret(randomBytes(10), randomBytes(54), randomBytes(64));
  const lines = `initserver aclid=7 virtualserver_version=3.13.7${extra}`;
  socket.deliver(sessionPacket(crypt, 2, 0x20, 0, new TextEncoder().encode(lines)));
}

async function connectedClient(): Promise<ReturnType<typeof reconnectingClient>> {
  const made = reconnectingClient();
  const connecting = made.client.connect();
  const socket = await made.nextSocket(0);
  finishHandshake(made.client, socket);
  await connecting;
  return made;
}

describe("the reconnect loop", () => {
  it("tells `connected` whether it made the connection, and `disconnected` whether it will", async () => {
    const { client, sockets, nextSocket } = reconnectingClient();
    const connected: boolean[] = [];
    const disconnected: boolean[] = [];
    const reconnected = deferred();
    client.on("connected", (e) => {
      connected.push(e.reconnected);
      if (connected.length === 2) reconnected.resolve();
    });
    client.on("disconnected", (e) => disconnected.push(e.willReconnect));
    const first = client.connect();
    finishHandshake(client, await nextSocket(0));
    await first;

    sockets[0]!.close();
    await settle();
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    finishHandshake(client, await nextSocket(1));
    await reconnected.promise;
    await client.disconnect({ signal: AbortSignal.abort() });

    expect(connected).toEqual([false, true]);
    expect(disconnected).toEqual([true, false]);
  });

  it("asks shouldRetry once for a failure, and reports its refusal", async () => {
    const asked: number[] = [];
    const { client, sockets, nextSocket } = reconnectingClient(1_000, (_, attempt) => {
      asked.push(attempt);
      return false;
    });
    const disconnected: boolean[] = [];
    const dropped = deferred();
    client.on("disconnected", (e) => {
      disconnected.push(e.willReconnect);
      dropped.resolve();
    });
    const first = client.connect();
    finishHandshake(client, await nextSocket(0));
    await first;

    sockets[0]!.close();
    await dropped.promise;
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();

    expect(disconnected).toEqual([false]);
    expect(asked).toEqual([1]);
    expect(sockets).toHaveLength(1);
  });

  it("keeps retrying when its own attempt drops before the loop resumes", async () => {
    const { client, sockets, logs, nextSocket, waitForLog } = await connectedClient();
    sockets[0]!.close();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = await nextSocket(1);

    // The server finishes the handshake and stops in the same datagram.
    finishHandshake(client, second, "\nnotifyclientleftview clid=7 reasonid=11 reasonmsg=stop");
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    const third = await nextSocket(2);
    expect(logs).not.toContain("reconnected");

    finishHandshake(client, third);
    await waitForLog((l) => l === "reconnected");
    expect(client.status).toBe("connected");
    await client.disconnect({ signal: AbortSignal.abort() });
  });

  it("ends when the client is connected by hand during the wait", async () => {
    const { client, sockets, nextSocket, waitForLog } = reconnectingClient(1_000);
    const first = client.connect();
    finishHandshake(client, await nextSocket(0));
    await first;

    const dropped = deferred();
    client.once("disconnected", () => dropped.resolve());
    sockets[0]!.close();
    await dropped.promise;
    expect(client.status).toBe("disconnected");

    const byHand = client.connect();
    finishHandshake(client, await nextSocket(1));
    await byHand;

    await vi.advanceTimersByTimeAsync(1_000);
    await waitForLog((l) => l.startsWith("reconnect loop ended"));
    // The loop has ended; nothing is left for it to do, so advance well past
    // another backoff and see that no attempt follows.
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(sockets).toHaveLength(2);
    expect(client.status).toBe("connected");
    await client.disconnect({ signal: AbortSignal.abort() });
  });
});
