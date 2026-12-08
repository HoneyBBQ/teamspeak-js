import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { md5Hex } from "./md5.js";

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("md5Hex", () => {
  // RFC 1321 §A.5 official test suite.
  it.each([
    ["", "d41d8cd98f00b204e9800998ecf8427e"],
    ["a", "0cc175b9c0f1b6a831c399e269772661"],
    ["abc", "900150983cd24fb0d6963f7d28e17f72"],
    ["message digest", "f96b697d7cb7938d525a2f31aaf161d0"],
    ["abcdefghijklmnopqrstuvwxyz", "c3fcd3d76192e4007dfb496cca67e13b"],
    [
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
      "d174ab98d277d9f5a5611c2c9f419d9f",
    ],
    [
      "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
      "57edf4a22be3c955ac49da2e2107b67a",
    ],
  ])("matches RFC 1321 vector for %j", (input, expected) => {
    expect(md5Hex(enc(input))).toBe(expected);
  });

  it.each([
    0, 1, 2, 15, 31, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 255, 256, 1024, 4096,
    200_000,
  ])("matches node:crypto across block boundaries (length %i)", (length) => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      bytes[i] = (i * 31 + 17) & 0xff;
    }
    const expected = createHash("md5").update(bytes).digest("hex");
    expect(md5Hex(bytes)).toBe(expected);
  });

  it("hashes only the active subarray slice when byteOffset is non-zero", () => {
    const backing = new Uint8Array(200);
    for (let i = 0; i < backing.length; i++) backing[i] = i;
    const view = backing.subarray(17, 17 + 130);
    const expected = createHash("md5").update(view).digest("hex");
    expect(md5Hex(view)).toBe(expected);
  });
});
