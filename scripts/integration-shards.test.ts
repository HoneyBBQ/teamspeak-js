import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  IDLE_FILE,
  INSTANCE_FILE,
  SHARDS,
  matrixPayload,
  shardByName,
} from "./integration-shards.mts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LIVE_DIR = join(REPO_ROOT, "test/seam/live");

function walkIntegrationFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkIntegrationFiles(full));
    else if (entry.name.endsWith("integration.test.ts")) {
      out.push(relative(REPO_ROOT, full).replaceAll("\\", "/"));
    }
  }
  return out.sort();
}

describe("integration-shards manifest", () => {
  it("partitions every live integration test file on disk exactly once", () => {
    const onDisk = walkIntegrationFiles(LIVE_DIR);
    const assigned = [...SHARDS.flatMap((shard) => shard.files), IDLE_FILE, INSTANCE_FILE];
    const counts = new Map<string, number>();
    for (const file of assigned) {
      counts.set(file, (counts.get(file) ?? 0) + 1);
      expect(existsSync(join(REPO_ROOT, file)), `${file} must exist on disk`).toBe(true);
    }

    const duplicates = [...counts.entries()].filter(([, n]) => n > 1).map(([f]) => f);
    expect(duplicates, "duplicate shard assignments").toEqual([]);
    expect([...assigned].sort()).toEqual(onDisk);
  });

  it("assigns S3, HTTPS, and destructive instance setup to the exact shards that need them", () => {
    const s3Shards = SHARDS.filter((s) => s.needsS3);
    expect(s3Shards).toHaveLength(1);
    expect(s3Shards[0]?.files).toContain("test/seam/live/client/s3.integration.test.ts");

    const httpsShards = SHARDS.filter((s) => s.needsHttps);
    expect(httpsShards).toHaveLength(1);
    expect(httpsShards[0]?.files).toContain("test/seam/live/query/web.https.integration.test.ts");

    const instanceShards = SHARDS.filter((s) => s.runInstance);
    expect(instanceShards).toHaveLength(1);
  });

  it("emits unique matrix entries and rejects unknown shard names", () => {
    const matrix = matrixPayload();
    expect(matrix.map((m) => m.name)).toEqual(SHARDS.map((s) => s.name));
    expect(new Set(matrix.map((m) => m.name)).size).toBe(SHARDS.length);
    for (const shard of SHARDS) {
      expect(shardByName(shard.name)).toBe(shard);
    }
    expect(() => shardByName("nonexistent")).toThrow(/unknown integration shard/);
  });
});
