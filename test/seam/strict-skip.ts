/**
 * CI Zero-Silent-Skip Gate (`TEAMSPEAK_CI_STRICT=1`).
 *
 * Locally (when `TEAMSPEAK_CI_STRICT` is unset or `"0"`), live integration
 * suites skip gracefully when environment variables are absent or a server
 * family does not support a feature.
 *
 * In CI (`TEAMSPEAK_CI_STRICT=1`), `TEAMSPEAK_SERVER_FAMILY` (`"ts3"` or
 * `"ts6"`) selects an explicit allowlist of skip categories that are genuinely
 * inapplicable to that matrix leg. Every other skip — a missing fixture
 * variable, an unprovisioned S3 lab on TS6, or an unexpected `skipIf` — throws
 * immediately instead of passing silently with zero assertions.
 */

export type MatrixFamily = "ts3" | "ts6";

/** Named skip categories evaluated against the active CI matrix leg allowlist. */
export type SkipCategory =
  /** TS6 S3 file transfer suite (unavailable on TS3). */
  | "s3"
  /** TS6 unchecked-storage S3 rename suite (unavailable on TS3). */
  | "s3-unchecked"
  /** TS6 screen-share / WebRTC signalling suites (unavailable on TS3). */
  | "stream-ts6"
  /** TS6-only commands or features (banfind, mytsid, guest ServerQuery). */
  | "ts6-only"
  /** TS3-only quirks (unsupported-streams rejection, no-guest rejection). */
  | "ts3-only"
  /** Raw TCP 10011 ServerQuery (dropped in TS6). */
  | "tcp-query-only"
  /** Per-transport branch inside a multi-transport loop (e.g. WebQuery lacks file ops or push events). */
  | "transport-mismatch"
  /** Opt-in high-puzzle flood test (`TEAMSPEAK_PUZZLE_EXPECTED`). */
  | "puzzle-opt-in"
  /** Destructive instance stop/delete suite (enabled only in the dedicated instance job). */
  | "destructive-opt-in"
  /** Inherent timing race when a channel stream-stop arrives before a stale watch check. */
  | "stream-stop-race"
  /** Missing fixture/server environment variable — never allowlisted under `TEAMSPEAK_CI_STRICT=1`. */
  | "env-missing";

/** Skip categories explicitly permitted on each CI matrix leg. */
export const CI_SKIP_ALLOWLIST: Readonly<Record<MatrixFamily, ReadonlySet<SkipCategory>>> = {
  ts3: new Set<SkipCategory>([
    "s3",
    "s3-unchecked",
    "stream-ts6",
    "ts6-only",
    "transport-mismatch",
    "puzzle-opt-in",
    "destructive-opt-in",
  ]),
  ts6: new Set<SkipCategory>([
    "ts3-only",
    "tcp-query-only",
    "transport-mismatch",
    "puzzle-opt-in",
    "destructive-opt-in",
    "stream-stop-race",
  ]),
};

/** Whether strict zero-silent-skip enforcement is active. */
export function isStrictCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["TEAMSPEAK_CI_STRICT"] === "1";
}

/**
 * Resolve the active CI matrix family (`"ts3"` or `"ts6"`).
 * Throws when `TEAMSPEAK_CI_STRICT=1` and the family is missing or unknown.
 */
export function strictServerFamily(env: NodeJS.ProcessEnv = process.env): MatrixFamily {
  const raw = (env["TEAMSPEAK_SERVER_FAMILY"] ?? env["TEAMSPEAK_QUERY_FAMILY"] ?? "").toLowerCase();
  if (raw === "ts3" || raw === "ts6") return raw;
  throw new Error(
    `[TEAMSPEAK_CI_STRICT=1] TEAMSPEAK_SERVER_FAMILY must be "ts3" or "ts6" (got ${JSON.stringify(raw)})`,
  );
}

/**
 * Guard for `describe.skipIf(...)` and `it.skipIf(...)` in live suites.
 *
 * Returns `false` when `condition` is false. When `condition` is true:
 * - Outside strict CI: returns `true` (skip normally).
 * - Under `TEAMSPEAK_CI_STRICT=1`: returns `true` only if `category` is
 *   explicitly allowlisted for the active matrix leg; otherwise throws so the
 *   suite fails instead of silently skipping.
 */
export function shouldSkip(
  condition: boolean,
  category: SkipCategory,
  detail: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!condition) return false;
  if (!isStrictCi(env)) return true;

  const family = strictServerFamily(env);
  if (CI_SKIP_ALLOWLIST[family].has(category)) return true;

  throw new Error(
    `[TEAMSPEAK_CI_STRICT=1] Unexpected skip in "${family}" matrix leg (category="${category}"): ${detail}`,
  );
}

/**
 * Guard for runtime `ctx.skip(...)` calls inside live tests.
 * Throws under `TEAMSPEAK_CI_STRICT=1` unless `category` is allowlisted for
 * the active matrix leg.
 */
export function strictSkip(
  ctx: { skip(note?: string): never },
  category: SkipCategory,
  detail: string,
  env: NodeJS.ProcessEnv = process.env,
): never {
  shouldSkip(true, category, detail, env);
  return ctx.skip(detail);
}

/**
 * Validate that required baseline live-fixture variables are present when
 * `TEAMSPEAK_CI_STRICT=1` is active.
 */
export function assertStrictEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (!isStrictCi(env)) return;
  const family = strictServerFamily(env);
  const missing: string[] = [];

  if (!env["TEAMSPEAK_ADDR"]) missing.push("TEAMSPEAK_ADDR");
  if (!env["TEAMSPEAK_QUERY_URL"] && !env["TEAMSPEAK_QUERY_HOST"]) {
    missing.push("TEAMSPEAK_QUERY_URL or TEAMSPEAK_QUERY_HOST");
  }
  if (family === "ts3" && !env["TEAMSPEAK_QUERY_HOST"]) {
    missing.push("TEAMSPEAK_QUERY_HOST (raw TCP query on TS3)");
  }
  if (family === "ts6" && !env["TEAMSPEAK_S3_ADDR"]) {
    missing.push("TEAMSPEAK_S3_ADDR (S3 lab on TS6)");
  }

  if (missing.length > 0) {
    throw new Error(
      `[TEAMSPEAK_CI_STRICT=1] Missing required environment variables for "${family}": ${missing.join(", ")}`,
    );
  }
}
