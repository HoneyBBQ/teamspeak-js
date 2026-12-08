import { describe, expect, it } from "vitest";
import { NoDataError } from "@honeybbq/teamspeak";
import { parseFileList } from "./list.js";

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe("parseFileList", () => {
  it("reads an empty field as no files", () => {
    expect(parseFileList("")).toEqual([]);
  });

  it("normalizes paths and parses timestamps", () => {
    const field = toBase64Utf8(
      JSON.stringify({
        contents: [
          { key: "dir/a.txt", last_modified: "2026-11-08T19:52:49.518Z", size: 2 },
          { key: "/already-leading.txt", last_modified: "soon", size: 0 },
        ],
      }),
    );
    expect(parseFileList(field)).toEqual([
      { path: "/dir/a.txt", size: 2n, modifiedAt: new Date("2026-11-08T19:52:49.518Z") },
      { path: "/already-leading.txt", size: 0n, modifiedAt: undefined },
    ]);
  });

  it("decodes multi-byte UTF-8 keys cleanly", () => {
    const field = toBase64Utf8(
      JSON.stringify({
        contents: [
          { key: "ü€/straße.txt", size: 12 },
          { key: "文档/会议纪要-2026.pdf", size: 3456 },
          { key: "🎵/track-🚀.ogg", size: 99 },
        ],
      }),
    );
    expect(parseFileList(field)).toEqual([
      { path: "/ü€/straße.txt", size: 12n, modifiedAt: undefined },
      { path: "/文档/会议纪要-2026.pdf", size: 3456n, modifiedAt: undefined },
      { path: "/🎵/track-🚀.ogg", size: 99n, modifiedAt: undefined },
    ]);
  });

  it("refuses invalid base64", () => {
    expect(() => parseFileList("!!!not-valid-base64!!!")).toThrow(NoDataError);
  });

  it.each([
    "not json",
    "null",
    "{}",
    '{"contents":{}}',
    '{"contents":[null]}',
    '{"contents":[{"size":1}]}',
    '{"contents":[{"key":"a","size":-1}]}',
    '{"contents":[{"key":"a","size":1.5}]}',
    '{"contents":[{"key":"a","size":"1"}]}',
  ])("refuses the malformed list %j", (text) => {
    expect(() => parseFileList(toBase64Utf8(text))).toThrow(NoDataError);
  });
});
