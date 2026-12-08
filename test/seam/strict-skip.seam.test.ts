import { describe, expect, it } from "vitest";
import {
  CI_SKIP_ALLOWLIST,
  assertStrictEnv,
  isStrictCi,
  shouldSkip,
  strictServerFamily,
  strictSkip,
} from "./strict-skip.js";

describe("CI zero-silent-skip gate (TEAMSPEAK_CI_STRICT=1)", () => {
  it("skips freely outside strict CI", () => {
    const env: NodeJS.ProcessEnv = {};
    expect(isStrictCi(env)).toBe(false);
    expect(shouldSkip(false, "env-missing", "present", env)).toBe(false);
    expect(shouldSkip(true, "env-missing", "missing", env)).toBe(true);
    expect(shouldSkip(true, "s3", "no s3", env)).toBe(true);
    expect(() => assertStrictEnv(env)).not.toThrow();
  });

  it("rejects missing or invalid TEAMSPEAK_SERVER_FAMILY in strict CI", () => {
    expect(() => strictServerFamily({ TEAMSPEAK_CI_STRICT: "1" })).toThrow(
      /TEAMSPEAK_SERVER_FAMILY/,
    );
    expect(() =>
      strictServerFamily({ TEAMSPEAK_CI_STRICT: "1", TEAMSPEAK_SERVER_FAMILY: "ts5" }),
    ).toThrow(/TEAMSPEAK_SERVER_FAMILY/);
  });

  it("enforces the TS3 matrix leg allowlist and rejects unexpected skips", () => {
    const ts3: NodeJS.ProcessEnv = {
      TEAMSPEAK_CI_STRICT: "1",
      TEAMSPEAK_SERVER_FAMILY: "ts3",
    };

    // Allowed on TS3
    expect(shouldSkip(true, "s3", "S3 is TS6 only", ts3)).toBe(true);
    expect(shouldSkip(true, "s3-unchecked", "S3 unchecked is TS6 only", ts3)).toBe(true);
    expect(shouldSkip(true, "stream-ts6", "Streams are TS6 only", ts3)).toBe(true);
    expect(shouldSkip(true, "ts6-only", "banfind is TS6 only", ts3)).toBe(true);
    expect(shouldSkip(true, "puzzle-opt-in", "puzzle opt-in", ts3)).toBe(true);

    // Forbidden on TS3
    expect(() => shouldSkip(true, "env-missing", "TEAMSPEAK_ADDR missing", ts3)).toThrow(
      /Unexpected skip in "ts3".*env-missing/,
    );
    expect(() => shouldSkip(true, "tcp-query-only", "TCP query missing", ts3)).toThrow(
      /Unexpected skip in "ts3".*tcp-query-only/,
    );
    expect(() => shouldSkip(true, "ts3-only", "TS3 check skipped on TS3", ts3)).toThrow(
      /Unexpected skip in "ts3".*ts3-only/,
    );
  });

  it("enforces the TS6 matrix leg allowlist and rejects unexpected skips", () => {
    const ts6: NodeJS.ProcessEnv = {
      TEAMSPEAK_CI_STRICT: "1",
      TEAMSPEAK_SERVER_FAMILY: "ts6",
    };

    // Allowed on TS6
    expect(shouldSkip(true, "ts3-only", "TS3 no-streams quirk", ts6)).toBe(true);
    expect(shouldSkip(true, "tcp-query-only", "TS6 dropped raw TCP 10011", ts6)).toBe(true);
    expect(shouldSkip(true, "transport-mismatch", "WebQuery has no file ops", ts6)).toBe(true);

    // Forbidden on TS6
    expect(() => shouldSkip(true, "s3", "S3 lab missing on TS6", ts6)).toThrow(
      /Unexpected skip in "ts6".*s3/,
    );
    expect(() => shouldSkip(true, "stream-ts6", "Streams skipped on TS6", ts6)).toThrow(
      /Unexpected skip in "ts6".*stream-ts6/,
    );
    expect(() => shouldSkip(true, "env-missing", "TEAMSPEAK_ADDR missing", ts6)).toThrow(
      /Unexpected skip in "ts6".*env-missing/,
    );
  });

  it("wraps ctx.skip via strictSkip so disallowed runtime skips throw instead of skipping", () => {
    let skippedWith: string | undefined;
    const fakeCtx = {
      skip(note?: string): never {
        skippedWith = note;
        throw new Error("CTX_SKIP_CALLED");
      },
    };

    const ts6: NodeJS.ProcessEnv = {
      TEAMSPEAK_CI_STRICT: "1",
      TEAMSPEAK_SERVER_FAMILY: "ts6",
    };

    expect(() => strictSkip(fakeCtx, "env-missing", "no admin query", ts6)).toThrow(
      /TEAMSPEAK_CI_STRICT=1/,
    );
    expect(skippedWith).toBeUndefined();

    expect(() => strictSkip(fakeCtx, "ts3-only", "only applies to TS3", ts6)).toThrow(
      "CTX_SKIP_CALLED",
    );
    expect(skippedWith).toBe("only applies to TS3");
  });

  it("never allowlists env-missing on any matrix leg and validates baseline env", () => {
    expect(CI_SKIP_ALLOWLIST.ts3.has("env-missing")).toBe(false);
    expect(CI_SKIP_ALLOWLIST.ts6.has("env-missing")).toBe(false);

    expect(() =>
      assertStrictEnv({
        TEAMSPEAK_CI_STRICT: "1",
        TEAMSPEAK_SERVER_FAMILY: "ts6",
        TEAMSPEAK_ADDR: "127.0.0.1:9987",
        TEAMSPEAK_QUERY_URL: "http://127.0.0.1:10080",
      }),
    ).toThrow(/TEAMSPEAK_S3_ADDR/);

    expect(() =>
      assertStrictEnv({
        TEAMSPEAK_CI_STRICT: "1",
        TEAMSPEAK_SERVER_FAMILY: "ts6",
        TEAMSPEAK_ADDR: "127.0.0.1:9987",
        TEAMSPEAK_QUERY_URL: "http://127.0.0.1:10080",
        TEAMSPEAK_S3_ADDR: "127.0.0.1:9989",
      }),
    ).not.toThrow();
  });
});
