import { afterEach, describe, expect, it } from "vitest";
import { Client, generateIdentitySync } from "@honeybbq/teamspeak/client";
import { Pacer, paced, resendOnFlood } from "../../examples/flood-control.js";
import { FakeVoiceServer } from "./helpers/fake-voice-server.js";

const identity = generateIdentitySync(0);

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !condition(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(condition()).toBe(true);
}

let server: FakeVoiceServer | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.disconnect({ signal: AbortSignal.timeout(50) }).catch(() => {});
  client = undefined;
  await server?.close().catch(() => {});
  server = undefined;
});

describe("the resend recipe of examples/flood-control.ts", () => {
  // The server named a wait and did not run the command: the recipe pauses for
  // twice the wait, sends it again under a new return code, and holds every
  // other line meanwhile.
  it("sends a refused command again after twice the wait, with the others held", async () => {
    const sent: Array<{ name: string; rc: string | undefined; at: number }> = [];
    let firstWhoami = true;

    server = await FakeVoiceServer.start({
      onCommand: (ctx) => {
        sent.push({ name: ctx.name, rc: ctx.returnCode, at: performance.now() });
        if (ctx.name === "whoami" && firstWhoami) {
          firstWhoami = false;
          ctx.replyError(524, "too many commands", "extra_msg=retry\\sin\\s100ms");
          return;
        }
        ctx.replyError(0, "ok");
      },
    });

    const pacer = new Pacer({ perSecond: 1000, burst: 100, start: 100 });
    client = new Client(identity, server.hostPort, "FloodBot", {
      lineMiddleware: [resendOnFlood(pacer), paced(pacer)],
    });
    await client.connect({ signal: AbortSignal.timeout(5_000) });

    const first = client.exec("whoami");
    await until(() => sent.length >= 1);
    const other = client.exec("clientlist");

    // While paused for 2 * 100ms = 200ms, neither resend nor held command leaves.
    await new Promise((r) => setTimeout(r, 120));
    expect(sent).toHaveLength(1);

    await Promise.all([expect(first).resolves.toEqual([]), expect(other).resolves.toEqual([])]);
    expect(sent).toHaveLength(3);
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(185);
    expect(sent[2]!.at - sent[0]!.at).toBeGreaterThanOrEqual(185);

    const whoamis = sent.filter((s) => s.name === "whoami");
    expect(whoamis).toHaveLength(2);
    expect(whoamis[0]!.rc).not.toBe(whoamis[1]!.rc);
  });

  it("gives up after three resends with the server's error", async () => {
    let attempts = 0;
    server = await FakeVoiceServer.start({
      onCommand: (ctx) => {
        attempts++;
        ctx.replyError(524, "too many commands", "extra_msg=retry\\sin\\s5ms");
      },
    });

    const pacer = new Pacer({ perSecond: 1000, burst: 100, start: 100 });
    client = new Client(identity, server.hostPort, "FloodBot", {
      lineMiddleware: [resendOnFlood(pacer), paced(pacer)],
    });
    await client.connect({ signal: AbortSignal.timeout(5_000) });

    await expect(client.exec("whoami")).rejects.toMatchObject({ code: 524 });
    expect(attempts).toBe(4);
  });
});
