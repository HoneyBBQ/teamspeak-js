/**
 * Live test that a command made by a create is the one that gets the row it
 * made, however the server orders it against the `error` line, and that the
 * command sent right after never gets it.
 *
 * Opt-in like the rest of the integration suite: they run when the fixture has
 * provisioned a query endpoint.
 *
 *   source /tmp/ts3-fixture.env && pnpm vitest run --project integration test/seam/live/query/late-rows.integration.test.ts --reporter=verbose
 */

import { afterAll, describe, expect, it } from "vitest";
import { QueryClient } from "@honeybbq/teamspeak/query";
import { CONNECT_TIMEOUT_MS, KINDS, LiveSession, optionsFor, sleep } from "../../helpers/live.js";
import { shouldSkip } from "../../strict-skip.js";

const PERSISTENT_KINDS = KINDS.filter((kind) => kind !== "web");

describe.skipIf(
  shouldSkip(
    PERSISTENT_KINDS.length === 0,
    "env-missing",
    "no persistent ServerQuery transport is provisioned",
  ),
)("rows that follow an error line — live", () => {
  const session = new LiveSession();
  afterAll(async () => {
    await session.close();
  });

  // TeamSpeak 6 over SSH writes a create's row after its `error` line when
  // other sessions are busy: with two others creating and deleting channels,
  // about a quarter of the creates below lost their id, and about as many
  // handed a stray row to the command after them, before this was handled.
  // Idle, it is rare, so the load is part of the test. Whatever the ordering,
  // every create has its own id and no other command is given a stray row.
  // WebQuery answers each command whole, so there is no ordering to test.
  it.each(PERSISTENT_KINDS)(
    "%s: every channelcreate has its id and the command after it its own rows",
    async (kind) => {
      const knownHosts = kind === "ssh" ? await session.ensureKnownHosts() : "";
      const options = optionsFor(kind, knownHosts, "ts-js-late", false);
      const client = new QueryClient(options);
      const others = [new QueryClient(options), new QueryClient(options)];
      await client.connect({ signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      for (const other of others) {
        await other.connect({ signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      }
      const tag = Date.now() % 1_000_000;
      const state = { stop: false };
      const churn = async (other: QueryClient, k: number): Promise<void> => {
        while (!state.stop) {
          const made = await other
            .exec(`channelcreate channel_name=churn-${tag}-${k}-${Date.now()}`)
            .catch(() => []);
          const cid = made[0]?.["cid"];
          if (cid !== undefined)
            await other.exec(`channeldelete cid=${cid} force=1`).catch(() => {});
          await sleep(30);
        }
      };
      const loads = others.map((other, k) => churn(other, k));
      let missing = 0;
      const strays: unknown[] = [];
      try {
        for (let i = 0; i < 150; i++) {
          const made = await client.exec(`channelcreate channel_name=late-${tag}-${i}`);
          const next = await client.exec("whoami");
          const cid = made[0]?.["cid"];
          if (cid === undefined) missing++;
          if (next.length !== 1 || next[0]?.["cid"] !== undefined) strays.push(next);
          if (cid !== undefined) await client.exec(`channeldelete cid=${cid} force=1`);
          await sleep(60);
        }
      } finally {
        state.stop = true;
        await Promise.all(loads);
        for (const c of [client, ...others]) await c.disconnect().catch(() => {});
      }
      expect(strays, "rows handed to the command after a create").toEqual([]);
      expect(missing, "creates answered without their id").toBe(0);
    },
    180_000,
  );
});
