/**
 * Fail-closed CI path classifier for live integration tests.
 *
 * Releases (`workflow_call`), scheduled runs (`schedule`), and manual runs
 * (`workflow_dispatch`) always run every integration shard plus the 300-second
 * ServerQuery idle contract test. For `pull_request` and `push`, changed paths
 * skip live integration only when every changed file is provably outside the
 * live-runtime boundary, and run the 5.5-minute idle suite only when query
 * code, server images, dependencies, or CI harness files changed.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface ChangeClassification {
  readonly runIntegration: boolean;
  readonly runIdle: boolean;
  readonly reason: string;
}

const NON_INTEGRATION_EXACT = new Set([
  ".gitignore",
  ".oxfmtrc.json",
  ".oxlintrc.jsonc",
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "codecov.yml",
  "osv-scanner.toml",
  "tsdoc.json",
  "typedoc.jsonc",
  ".github/dependabot.yml",
  ".github/workflows/codeql.yml",
  ".github/workflows/docs.yml",
  ".github/workflows/nightly.yml",
  ".github/workflows/osv-scanner.yml",
  ".github/workflows/release.yml",
  ".github/workflows/scorecard.yml",
]);

const NON_INTEGRATION_PREFIXES = [
  ".changeset/",
  "api/",
  "docs/",
  "examples/",
  "test/types/",
  "website/",
] as const;

const CI_HARNESS_SCRIPTS = new Set([
  "scripts/ci-changes.mts",
  "scripts/ci-image.sh",
  "scripts/integration-shards.mts",
  "scripts/s3-lab.sh",
  "scripts/ts3-fixture.sh",
  "scripts/webquery-tls.sh",
]);

const IDLE_TRIGGER_EXACT = new Set([
  ".github/workflows/ci.yml",
  ".pnpmfile.cjs",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/ci-changes.mts",
  "scripts/ci-image.sh",
  "scripts/integration-shards.mts",
  "scripts/ts3-fixture.sh",
  "test/seam/helpers/live.ts",
  "test/seam/live/query/idle.integration.test.ts",
  "test/seam/strict-skip.ts",
  "vitest.config.ts",
]);

const IDLE_TRIGGER_PREFIXES = ["ci/images/", "src/query/"] as const;

const ZERO_SHA = /^0+$/;

/** True only when the path is provably irrelevant to live TeamSpeak integration suites. */
export function isNonIntegrationPath(rawPath: string): boolean {
  const file = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (NON_INTEGRATION_EXACT.has(file)) return true;
  if (NON_INTEGRATION_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  if (/^api-extractor\.[^/]+\.jsonc?$/.test(file)) return true;
  if (
    file.startsWith("scripts/") &&
    !CI_HARNESS_SCRIPTS.has(file) &&
    (file.endsWith(".mts") || file.endsWith(".test.ts"))
  ) {
    return true;
  }
  return false;
}

/** True when the path can affect ServerQuery idle behavior or the CI idle harness. */
export function isIdleTriggerPath(rawPath: string): boolean {
  const file = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (IDLE_TRIGGER_EXACT.has(file)) return true;
  return IDLE_TRIGGER_PREFIXES.some((prefix) => file.startsWith(prefix));
}

/** Decide which live-integration tiers must run for `eventName` and `changedFiles`. */
export function classifyChanges(
  changedFiles: readonly string[] | undefined,
  eventName: string,
): ChangeClassification {
  if (
    eventName === "workflow_call" ||
    eventName === "schedule" ||
    eventName === "workflow_dispatch"
  ) {
    return {
      runIntegration: true,
      runIdle: true,
      reason: `event ${eventName} always runs full live integration`,
    };
  }

  if (changedFiles === undefined || changedFiles.length === 0) {
    return {
      runIntegration: true,
      runIdle: true,
      reason: "fail-closed: changed file list unavailable or empty",
    };
  }

  const integrationRelevant = changedFiles.filter((file) => !isNonIntegrationPath(file));
  if (integrationRelevant.length === 0) {
    return {
      runIntegration: false,
      runIdle: false,
      reason: `all ${changedFiles.length} changed file(s) are outside live integration scope`,
    };
  }

  const idleRelevant = changedFiles.filter(isIdleTriggerPath);
  if (idleRelevant.length > 0) {
    return {
      runIntegration: true,
      runIdle: true,
      reason: `query/image/harness change (${idleRelevant[0]}) triggers shards + idle`,
    };
  }

  return {
    runIntegration: true,
    runIdle: false,
    reason: `runtime change (${integrationRelevant[0]}) triggers sharded integration; idle deferred to nightly/release`,
  };
}

function gitDiffNames(...args: string[]): string[] | undefined {
  try {
    const out = execFileSync("git", ["diff", "--name-only", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return undefined;
  }
}

function detectChangedFiles(env: NodeJS.ProcessEnv): string[] | undefined {
  const eventName = env["GITHUB_EVENT_NAME"] ?? "";
  if (eventName === "pull_request") {
    const baseRef = env["GITHUB_BASE_REF"];
    if (!baseRef) return undefined;
    return gitDiffNames(`origin/${baseRef}...HEAD`);
  }
  if (eventName === "push") {
    const before = env["GITHUB_BEFORE"] ?? "";
    const sha = env["GITHUB_SHA"] ?? "HEAD";
    if (!before || ZERO_SHA.test(before)) return undefined;
    return gitDiffNames(`${before}..${sha}`);
  }
  return undefined;
}

function main(): void {
  const eventName = process.env["GITHUB_EVENT_NAME"] ?? "";
  const files =
    eventName === "pull_request" || eventName === "push"
      ? detectChangedFiles(process.env)
      : undefined;
  const result = classifyChanges(files, eventName);

  console.error(
    `[ci-changes] event=${eventName || "(unset)"} files=${files?.length ?? "n/a"} ` +
      `run_integration=${result.runIntegration} run_idle=${result.runIdle} — ${result.reason}`,
  );

  const outputPath = process.env["GITHUB_OUTPUT"];
  if (outputPath) {
    appendFileSync(
      outputPath,
      `run_integration=${result.runIntegration}\nrun_idle=${result.runIdle}\n`,
    );
  } else {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
