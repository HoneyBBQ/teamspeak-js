/**
 * Live tests of `QueryClient.stats` and of the version helpers against the
 * version a real server reports, over every transport the fixture provisioned.
 *
 * Opt-in like the rest of the integration suite: they run when the fixture has
 * provisioned a query endpoint.
 *
 *   source /tmp/ts3-fixture.env && pnpm vitest run --project integration test/seam/live/query/stats.integration.test.ts --reporter=verbose
 */

import { afterAll, describe, expect, it } from "vitest";
import {
  getVersion,
  serverFamilyForVersion,
  uidAlgorithmForVersion,
  whoAmI,
} from "@honeybbq/teamspeak";
import { QueryClient } from "@honeybbq/teamspeak/query";
import {
  CONNECT_TIMEOUT_MS,
  KINDS,
  LiveSession,
  QUERY_API_KEY,
  SERVER_FAMILY,
  SSH_PASSWORD,
  optionsFor,
} from "../../helpers/live.js";
import { shouldSkip } from "../../strict-skip.js";

describe.skipIf(
  shouldSkip(KINDS.length === 0, "env-missing", "no ServerQuery transport is provisioned"),
)("QueryClient.stats and the version helpers — live", () => {
  const session = new LiveSession();
  afterAll(async () => {
    await session.close();
  });

  it.each(KINDS)(
    "%s: the counters grow with each command, and the address leaks no secret",
    async (kind) => {
      const knownHosts = kind === "ssh" ? await session.ensureKnownHosts() : "";
      const client = new QueryClient(optionsFor(kind, knownHosts, "ts-js-stats", false));
      expect(client.stats.transport).toBeUndefined();
      await client.connect({ signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      try {
        const before = client.stats;
        console.log(kind, "stats after connect:", before);
        expect(before.transport).toBe(kind);
        expect(before.connectedAt).toBeInstanceOf(Date);
        expect(before.bytesSent).toBeGreaterThan(0);
        expect(before.bytesReceived).toBeGreaterThan(0);
        expect(before.address).not.toContain(QUERY_API_KEY === "" ? "\0" : QUERY_API_KEY);
        expect(before.address).not.toContain(SSH_PASSWORD === "" ? "\0" : SSH_PASSWORD);
        await whoAmI(client);
        const after = client.stats;
        expect(after.bytesSent).toBeGreaterThan(before.bytesSent);
        expect(after.bytesReceived).toBeGreaterThan(before.bytesReceived);
        expect(after.connectedAt).toEqual(before.connectedAt);

        const { version } = await getVersion(client);
        expect(client.serverVersion).toBe(version);
        expect(client.serverFamily).toBe(serverFamilyForVersion(version));
        if (SERVER_FAMILY !== "") expect(serverFamilyForVersion(version)).toBe(SERVER_FAMILY);
        expect(uidAlgorithmForVersion(version)).toBe(SERVER_FAMILY === "ts6" ? "sha256" : "sha1");
      } finally {
        await client.disconnect().catch(() => {});
      }
      expect(client.stats.transport).toBeUndefined();
    },
    40_000,
  );
});
