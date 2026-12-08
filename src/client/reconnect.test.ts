import { describe, it, expect } from "vitest";
import { defaultClientShouldRetry } from "./reconnect.js";
import { AlreadyConnectedError, ServerError, TeamspeakError } from "@honeybbq/teamspeak";
import { ConnectionTimeoutError, InvalidAddressError } from "./errors.js";

describe("defaultClientShouldRetry", () => {
  // Retrying a ban makes it worse; retrying a dropped packet fixes it.
  it("treats a ban as permanent", () => {
    expect(
      defaultClientShouldRetry(new ServerError(3329, "connection failed, you are banned")),
    ).toBe(false);
    expect(defaultClientShouldRetry(new ServerError(3331, "flood ban"))).toBe(false);
  });

  // The codes once listed here were wrong: 1029 and 1030 are not the password
  // refusals, and 2569 is group modify power, so a wrong password was retried.
  it("treats the real password and permission refusals as permanent", () => {
    expect(defaultClientShouldRetry(new ServerError(1028, "invalid server password"))).toBe(false);
    expect(defaultClientShouldRetry(new ServerError(781, "invalid channel password"))).toBe(false);
    expect(defaultClientShouldRetry(new ServerError(2568, "insufficient client permissions"))).toBe(
      false,
    );
    expect(defaultClientShouldRetry(new ServerError(1029, "deployment active"))).toBe(true);
  });

  // The server also refuses transiently: a reconnect made while it still holds
  // the dropped session fails with 521 until it reaps the zombie. Giving up on
  // that would mean never recovering from an ordinary drop.
  it("keeps retrying an unrecognised server error", () => {
    expect(
      defaultClientShouldRetry(new ServerError(521, "too many clones already connected")),
    ).toBe(true);
    expect(defaultClientShouldRetry(new ServerError(9999, "something else"))).toBe(true);
  });

  it("treats a transport failure as worth retrying", () => {
    expect(defaultClientShouldRetry(new Error("read ECONNRESET"))).toBe(true);
    expect(defaultClientShouldRetry(new ConnectionTimeoutError())).toBe(true);
  });

  it("stops once the client is connected already", () => {
    expect(defaultClientShouldRetry(new AlreadyConnectedError())).toBe(false);
    expect(defaultClientShouldRetry(new InvalidAddressError("x:0", "bad port"))).toBe(false);
  });

  it("treats a plain TeamspeakError as worth retrying", () => {
    expect(defaultClientShouldRetry(new TeamspeakError("connection closed"))).toBe(true);
  });
});
