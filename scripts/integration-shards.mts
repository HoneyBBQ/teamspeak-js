/**
 * Single source of truth for sharding live integration suites across CI jobs.
 *
 * `scripts/integration-shards.test.ts` asserts that `SHARDS`, `INSTANCE_FILE`,
 * and `IDLE_FILE` form an exact disjoint partition of every
 * `test/seam/live/**\/*integration.test.ts` file on disk, so adding a new live
 * suite without assigning it to a shard fails unit tests immediately.
 */

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface IntegrationShard {
  readonly name: string;
  readonly needsS3: boolean;
  readonly needsHttps: boolean;
  readonly runInstance: boolean;
  readonly files: readonly string[];
}

export const IDLE_FILE = "test/seam/live/query/idle.integration.test.ts";
export const INSTANCE_FILE = "test/seam/live/query/instance.integration.test.ts";

/**
 * Balanced live-integration shards. Only the shard containing `s3.integration.test.ts`
 * starts the RustFS + TS6 S3 lab, only the shard containing `web.https.integration.test.ts`
 * starts the HTTPS WebQuery front, and only one shard runs the destructive
 * `instance.integration.test.ts` suite after its non-destructive files finish.
 */
export const SHARDS: readonly IntegrationShard[] = [
  {
    name: "client-core",
    needsS3: true,
    needsHttps: false,
    runInstance: false,
    files: [
      "test/seam/live/client/integration.test.ts",
      "test/seam/live/client/s3.integration.test.ts",
      "test/seam/live/client/avatars.integration.test.ts",
      "test/seam/live/client/antiflood.integration.test.ts",
      "test/seam/live/client/ban-duration.integration.test.ts",
      "test/seam/live/client/records.integration.test.ts",
      "test/seam/live/client/transport-loss.integration.test.ts",
      "test/seam/live/client/audit-corrections.integration.test.ts",
      "test/seam/live/client/command-lifecycle.integration.test.ts",
      "test/seam/live/client/puzzle.integration.test.ts",
    ],
  },
  {
    name: "voice-stream",
    needsS3: false,
    needsHttps: true,
    runInstance: false,
    files: [
      "test/seam/live/stream/streams.integration.test.ts",
      "test/seam/live/stream/webrtc.integration.test.ts",
      "test/seam/live/client/voice-relay.integration.test.ts",
      "test/seam/live/client/voice-features.integration.test.ts",
      "test/seam/live/client/view.integration.test.ts",
      "test/seam/live/client/voice-fields.integration.test.ts",
      "test/seam/live/query/integration.test.ts",
      "test/seam/live/query/admin.integration.test.ts",
      "test/seam/live/query/batches.integration.test.ts",
      "test/seam/live/query/messages-and-groups.integration.test.ts",
      "test/seam/live/query/web.https.integration.test.ts",
    ],
  },
  {
    name: "query-ops",
    needsS3: false,
    needsHttps: false,
    runInstance: true,
    files: [
      "test/seam/live/query/late-rows.integration.test.ts",
      "test/seam/live/query/file-transfers.integration.test.ts",
      "test/seam/live/query/permissions.integration.test.ts",
      "test/seam/live/query/files.integration.test.ts",
      "test/seam/live/query/audit-fields.integration.test.ts",
      "test/seam/live/query/reconnect.integration.test.ts",
      "test/seam/live/query/stats.integration.test.ts",
    ],
  },
];

export function shardByName(name: string): IntegrationShard {
  const found = SHARDS.find((shard) => shard.name === name);
  if (found === undefined) {
    throw new Error(
      `unknown integration shard ${JSON.stringify(name)}; expected one of ${SHARDS.map((s) => s.name).join(", ")}`,
    );
  }
  return found;
}

export function matrixPayload(): ReadonlyArray<{
  readonly name: string;
  readonly needs_s3: boolean;
  readonly needs_https: boolean;
  readonly run_instance: boolean;
}> {
  return SHARDS.map((shard) => ({
    name: shard.name,
    needs_s3: shard.needsS3,
    needs_https: shard.needsHttps,
    run_instance: shard.runInstance,
  }));
}

function main(argv: readonly string[]): void {
  const [command, arg] = argv;
  if (command === "matrix") {
    process.stdout.write(`${JSON.stringify(matrixPayload())}\n`);
    return;
  }
  if (command === "files" && arg !== undefined) {
    const shard = shardByName(arg);
    process.stdout.write(`${shard.files.join("\n")}\n`);
    return;
  }
  console.error("usage: node scripts/integration-shards.mts <matrix | files <shard-name>>");
  process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}
