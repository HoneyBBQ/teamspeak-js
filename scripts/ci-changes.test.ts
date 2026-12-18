import { describe, expect, it } from "vitest";
import { classifyChanges, isIdleTriggerPath, isNonIntegrationPath } from "./ci-changes.mts";

describe("ci-changes path classification", () => {
  it("always runs full integration + idle for release, schedule, and manual dispatch", () => {
    for (const event of ["workflow_call", "schedule", "workflow_dispatch"]) {
      expect(classifyChanges(["README.md"], event)).toMatchObject({
        runIntegration: true,
        runIdle: true,
      });
    }
  });

  it("fails closed when the diff is missing or empty", () => {
    expect(classifyChanges(undefined, "pull_request")).toMatchObject({
      runIntegration: true,
      runIdle: true,
    });
    expect(classifyChanges([], "push")).toMatchObject({
      runIntegration: true,
      runIdle: true,
    });
  });

  it("skips live integration for docs, website, changesets, OSV, type-consumer, and non-CI workflows", () => {
    const skipped = [
      "docs/guide.md",
      "website/app/page.tsx",
      "README.md",
      "CHANGELOG.md",
      ".changeset/some-fix.md",
      "osv-scanner.toml",
      "api/client.api.md",
      "api-extractor.core.json",
      "api-extractor.client.jsonc",
      "test/types/package-lock.json",
      ".github/workflows/osv-scanner.yml",
      ".github/workflows/codeql.yml",
      ".github/dependabot.yml",
      "scripts/check-docs.mts",
      "scripts/release-notes.test.ts",
    ];
    for (const file of skipped) {
      expect(isNonIntegrationPath(file), `${file} should be non-integration`).toBe(true);
    }
    expect(classifyChanges(skipped, "pull_request")).toMatchObject({
      runIntegration: false,
      runIdle: false,
    });
  });

  it("runs sharded integration without idle for client, stream, file, and core changes", () => {
    for (const files of [
      ["src/client/client.ts"],
      ["src/stream/streams.ts"],
      ["src/file/s3/index.ts"],
      ["src/core/protocol/parser.ts"],
      ["test/seam/live/client/voice-relay.integration.test.ts"],
      ["scripts/s3-lab.sh"],
      ["README.md", "src/client/voice.ts"],
    ]) {
      expect(classifyChanges(files, "pull_request"), JSON.stringify(files)).toMatchObject({
        runIntegration: true,
        runIdle: false,
      });
    }
  });

  it("runs both shards and idle for query, container image, dependency, and CI harness changes", () => {
    const triggers = [
      "src/query/ssh.ts",
      "src/query/node-ssh-connect.ts",
      "ci/images/Dockerfile.ts3",
      "ci/images/Dockerfile.ts6",
      "test/seam/live/query/idle.integration.test.ts",
      "test/seam/helpers/live.ts",
      "test/seam/strict-skip.ts",
      "scripts/ts3-fixture.sh",
      "scripts/integration-shards.mts",
      "scripts/ci-changes.mts",
      "package.json",
      "pnpm-lock.yaml",
      "vitest.config.ts",
      ".github/workflows/ci.yml",
    ];
    for (const file of triggers) {
      expect(isIdleTriggerPath(file), `${file} should trigger idle`).toBe(true);
      expect(classifyChanges([file], "pull_request")).toMatchObject({
        runIntegration: true,
        runIdle: true,
      });
    }
  });

  it("treats unknown new top-level files as integration-relevant (fail-closed)", () => {
    expect(classifyChanges(["new-runtime-config.json"], "pull_request")).toMatchObject({
      runIntegration: true,
      runIdle: false,
    });
  });
});
