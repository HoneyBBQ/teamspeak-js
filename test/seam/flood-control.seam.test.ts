import { describe, expect, it, onTestFinished, vi, type MockInstance } from "vitest";
import { Client, generateIdentitySync } from "@honeybbq/teamspeak/client";
import { Pacer, paced, resendOnFlood } from "../../examples/flood-control.js";
import { FakeVoiceServer, type FakeVoiceServerOptions } from "./helpers/fake-voice-server.js";

const identity = generateIdentitySync(0);

/**
 * Fake `setTimeout`/`setInterval`/`performance` — including `node:timers/promises`
 * used by `examples/flood-control.ts` — while leaving `setImmediate`, `nextTick`,
 * and real `node:dgram` UDP I/O untouched.
 */
function useFakeFloodClock(): void {
  onTestFinished(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  vi.useFakeTimers({
    fakeNodeBuiltins: true,
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
}

async function startFloodSeam(options: FakeVoiceServerOptions): Promise<{
  readonly client: Client;
  readonly pauseSpy: MockInstance<(ms: number) => void>;
  readonly nextPause: () => Promise<number>;
}> {
  const server = await FakeVoiceServer.start(options);
  onTestFinished(() => server.close().catch(() => {}));

  const pacer = new Pacer({ perSecond: 1000, burst: 100, start: 100 });
  const pauseQueue: number[] = [];
  let waitPause: ((ms: number) => void) | undefined;
  const originalPause = pacer.pause.bind(pacer);
  const pauseSpy = vi.spyOn(pacer, "pause").mockImplementation((ms) => {
    originalPause(ms);
    if (waitPause !== undefined) {
      const resolve = waitPause;
      waitPause = undefined;
      resolve(ms);
    } else {
      pauseQueue.push(ms);
    }
  });
  const nextPause = (): Promise<number> => {
    if (pauseQueue.length > 0) return Promise.resolve(pauseQueue.shift()!);
    return new Promise<number>((resolve) => {
      waitPause = resolve;
    });
  };

  const client = new Client(identity, server.hostPort, "FloodBot", {
    lineMiddleware: [resendOnFlood(pacer), paced(pacer)],
  });
  onTestFinished(() => client.disconnect({ signal: AbortSignal.timeout(500) }).catch(() => {}));
  await client.connect({ signal: AbortSignal.timeout(5_000) });

  return { client, pauseSpy, nextPause };
}

describe("the resend recipe of examples/flood-control.ts", () => {
  // The server named a wait and did not run the command: the recipe pauses for
  // twice the wait, sends it again under a new return code, and holds every
  // other line meanwhile.
  it("sends a refused command again after twice the wait, with the others held", async () => {
    useFakeFloodClock();

    const sent: Array<{ name: string; rc: string | undefined; at: number }> = [];
    let firstWhoami = true;

    const { client, pauseSpy, nextPause } = await startFloodSeam({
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

    const first = client.exec("whoami");
    first.catch(() => {});
    expect(await nextPause()).toBe(200);

    let otherSent = false;
    const other = client.exec("clientlist", {
      onSent: () => {
        otherSent = true;
      },
    });
    other.catch(() => {});

    // While paused for 2 * 100ms = 200ms, neither resend nor held command leaves.
    await vi.advanceTimersByTimeAsync(199);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(otherSent).toBe(false);
    expect(sent).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await Promise.all([expect(first).resolves.toEqual([]), expect(other).resolves.toEqual([])]);
    expect(otherSent).toBe(true);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(3);
    expect(sent[1]!.at - sent[0]!.at).toBe(200);
    expect(sent[2]!.at - sent[0]!.at).toBe(200);

    const whoamis = sent.filter((s) => s.name === "whoami");
    expect(whoamis).toHaveLength(2);
    expect(whoamis[0]!.rc).not.toBe(whoamis[1]!.rc);
  });

  it("gives up after three resends with the server's error", async () => {
    useFakeFloodClock();

    let attempts = 0;
    const { client, pauseSpy, nextPause } = await startFloodSeam({
      onCommand: (ctx) => {
        attempts++;
        ctx.replyError(524, "too many commands", "extra_msg=retry\\sin\\s5ms");
      },
    });

    const exec = client.exec("whoami");
    exec.catch(() => {});

    for (let resend = 0; resend < 3; resend++) {
      expect(await nextPause()).toBe(10);
      await vi.advanceTimersByTimeAsync(10);
    }

    await expect(exec).rejects.toMatchObject({ code: 524 });
    expect(pauseSpy).toHaveBeenCalledTimes(3);
    expect(attempts).toBe(4);
  });
});
