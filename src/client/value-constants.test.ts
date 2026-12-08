import { describe, expect, expectTypeOf, it } from "vitest";
import {
  ConnectPhase,
  EventName,
  GroupWhisperScope,
  GroupWhisperType,
  ResolveSource,
  ViewStatus,
} from "./index.js";

describe("ViewStatus", () => {
  it("is frozen and its type is exactly its values", () => {
    expect(Object.isFrozen(ViewStatus)).toBe(true);
    expectTypeOf<ViewStatus>().toEqualTypeOf<"empty" | "loading" | "live" | "stale">();
  });
});

describe("ConnectPhase", () => {
  it("is frozen and its type is exactly its values", () => {
    expect(Object.isFrozen(ConnectPhase)).toBe(true);
    expectTypeOf<ConnectPhase>().toEqualTypeOf<"open" | "handshake" | "join">();
  });
});

describe("ResolveSource", () => {
  it("is frozen and its type is exactly its values", () => {
    expect(Object.isFrozen(ResolveSource)).toBe(true);
    expectTypeOf<ResolveSource>().toEqualTypeOf<"SRV" | "TSDNS-SRV" | "TSDNS-Direct" | "Direct">();
  });
});

describe("GroupWhisperType and GroupWhisperScope", () => {
  it("are frozen with exact literal union types", () => {
    expect(Object.isFrozen(GroupWhisperType)).toBe(true);
    expect(Object.isFrozen(GroupWhisperScope)).toBe(true);
    expectTypeOf<GroupWhisperType>().toEqualTypeOf<0 | 1 | 2 | 3>();
    expectTypeOf<GroupWhisperScope>().toEqualTypeOf<0 | 1 | 2 | 3 | 4 | 5 | 6>();
  });
});

describe("EventName", () => {
  it("is frozen", () => {
    expect(Object.isFrozen(EventName)).toBe(true);
  });
});
