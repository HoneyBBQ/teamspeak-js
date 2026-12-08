import { describe, expect, it } from "vitest";
import { ServerFamily, TeamspeakError } from "@honeybbq/teamspeak";
import { S3TransferError, S3UnsupportedError } from "./errors.js";

const BRAND = Symbol.for("@honeybbq/teamspeak.error");

function brandedForeign(kinds: readonly string[]): unknown {
  const err = new Error("from another copy");
  Object.defineProperty(err, BRAND, { value: Object.freeze([...kinds]) });
  return err;
}

describe("S3TransferError", () => {
  it("extends TeamspeakError directly and never inherits FileTransferError", () => {
    const cause = new Error("boom");
    const err = new S3TransferError("failed", { status: 403, code: "AccessDenied", cause });

    expect(Object.getPrototypeOf(S3TransferError)).toBe(TeamspeakError);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(TeamspeakError);
    expect(err).toBeInstanceOf(S3TransferError);
    expect(err.name).toBe("S3TransferError");
    expect(Object.keys(err)).not.toContain("name");
    expect(err.status).toBe(403);
    expect(err.code).toBe("AccessDenied");
    expect(err.cause).toBe(cause);
    expect((err as unknown as Record<symbol, unknown>)[BRAND]).toEqual([
      "S3TransferError",
      "TeamspeakError",
    ]);
  });

  it("supports cross-copy Symbol.hasInstance without matching unrelated error kinds", () => {
    const foreignS3 = brandedForeign(["S3TransferError", "TeamspeakError"]);
    const foreignClassic = brandedForeign(["FileTransferError", "TeamspeakError"]);
    const foreignUnsupported = brandedForeign(["S3UnsupportedError", "TeamspeakError"]);

    expect(foreignS3 instanceof S3TransferError).toBe(true);
    expect(foreignS3 instanceof TeamspeakError).toBe(true);
    expect(foreignClassic instanceof S3TransferError).toBe(false);
    expect(foreignUnsupported instanceof S3TransferError).toBe(false);
    expect((null as unknown) instanceof S3TransferError).toBe(false);
    expect(("nope" as unknown) instanceof S3TransferError).toBe(false);
  });
});

describe("S3UnsupportedError", () => {
  it("extends TeamspeakError directly and freezes extensions", () => {
    const input = ["FILETIME", "STREAM_P2P"];
    const err = new S3UnsupportedError(ServerFamily.TS6, "6.0.0-beta13.1", input);
    input.push("mutated");

    expect(Object.getPrototypeOf(S3UnsupportedError)).toBe(TeamspeakError);
    expect(err).toBeInstanceOf(TeamspeakError);
    expect(err).toBeInstanceOf(S3UnsupportedError);
    expect(err).not.toBeInstanceOf(S3TransferError);
    expect(err.name).toBe("S3UnsupportedError");
    expect(Object.keys(err)).not.toContain("name");
    expect(err.family).toBe(ServerFamily.TS6);
    expect(err.version).toBe("6.0.0-beta13.1");
    expect(err.extensions).toEqual(["FILETIME", "STREAM_P2P"]);
    expect(Object.isFrozen(err.extensions)).toBe(true);
    expect(err.message).toBe(
      "S3 file transfer needs a server that names s3 among its extensions; this is ts6 (6.0.0-beta13.1), which names FILETIME, STREAM_P2P",
    );
  });

  it("formats unknown servers and empty metadata cleanly", () => {
    const err = new S3UnsupportedError(ServerFamily.Unknown, "", []);
    expect(err.message).toBe(
      "S3 file transfer needs a server that names s3 among its extensions; this is an unknown server, which names none",
    );
  });

  it("supports cross-copy Symbol.hasInstance", () => {
    const foreign = brandedForeign(["S3UnsupportedError", "TeamspeakError"]);
    expect(foreign instanceof S3UnsupportedError).toBe(true);
    expect(foreign instanceof TeamspeakError).toBe(true);
    expect(foreign instanceof S3TransferError).toBe(false);
  });
});
