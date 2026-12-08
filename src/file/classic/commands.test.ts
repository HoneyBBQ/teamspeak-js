import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ErrorCode,
  NoDataError,
  ServerError,
  TeamspeakError,
  asChannelID,
  asIconID,
  asUID,
} from "@honeybbq/teamspeak";
import type { CommandExecutor, CommandOptions, CommandRequest } from "@honeybbq/teamspeak";
import { encodeRequest } from "../../core/internal.js";
import {
  FileTransferError,
  FileTransferStage,
  asClientFileTransferID,
  asServerFileTransferID,
  classicAvatarPath,
  classicIconPath,
  createDirectory,
  deleteFile,
  getFileInfo,
  initFileDownload,
  initFileUpload,
  listActiveTransfers,
  listFiles,
  listFilesRecursive,
  removeAvatar,
  removeIcon,
  renameFile,
  stopFileTransfer,
} from "./index.js";
import { md5Hex } from "./md5.js";

type Row = Record<string, string>;

const dir = (name: string): Row => ({ name, size: "0", datetime: "1700000000", type: "0" });
const file = (name: string, size = 1, datetime = "1700000000"): Row => ({
  name,
  size: String(size),
  datetime,
  type: "1",
});

function area(tree: Record<string, Row[]>) {
  const asked: Array<{ path: string; cpw: unknown; options: CommandOptions | undefined }> = [];
  const client: CommandExecutor = {
    send: async (request, options) => {
      const params = Object.fromEntries(request.params ?? []);
      asked.push({ path: String(params["path"]), cpw: params["cpw"], options });
      const rows = tree[String(params["path"]).replace(/(.)\/$/, "$1")];
      if (rows === undefined) throw new ServerError(2051, "file not found");
      if (rows.length === 0) throw new ServerError(ErrorCode.DatabaseEmptyResult, "empty");
      return rows;
    },
  };
  return { client, asked };
}

function recording(...replies: Array<Row[] | Error>) {
  const lines: string[] = [];
  const requests: CommandRequest[] = [];
  const seenOptions: Array<CommandOptions | undefined> = [];
  const client: CommandExecutor = {
    send: async (request, options) => {
      requests.push(request);
      seenOptions.push(options);
      lines.push(encodeRequest(request, (p) => `HASH(${p})`));
      const reply = replies.shift() ?? [];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { client, lines, requests, seenOptions };
}

const cid = asChannelID(2n);

describe("branded file transfer IDs", () => {
  it("brands valid 16-bit integers and rejects out-of-range or non-integer values", () => {
    expect(asClientFileTransferID(0)).toBe(0);
    expect(asClientFileTransferID(65535)).toBe(65535);
    expect(asServerFileTransferID(0)).toBe(0);
    expect(asServerFileTransferID(65535)).toBe(65535);

    for (const bad of [-1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => asClientFileTransferID(bad)).toThrow(RangeError);
      expect(() => asServerFileTransferID(bad)).toThrow(RangeError);
    }
  });
});

describe("FileTransferError and FileTransferStage", () => {
  it("extends TeamspeakError with non-enumerable prototype name and cross-copy Symbol.hasInstance", () => {
    const cause = new Error("reset");
    const err = new FileTransferError("broken", { cause });

    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(TeamspeakError);
    expect(err).toBeInstanceOf(FileTransferError);
    expect(err.name).toBe("FileTransferError");
    expect(err.message).toBe("broken");
    expect(err.cause).toBe(cause);
    expect(Object.hasOwn(err, "name")).toBe(false);
    expect(FileTransferError.kind).toBe("FileTransferError");

    // Simulate an error instance created by another copy of the package.
    const foreign = Object.assign(new Error("foreign"), {
      [Symbol.for("@honeybbq/teamspeak.error")]: ["FileTransferError", "TeamspeakError"],
    });
    expect(foreign instanceof FileTransferError).toBe(true);
    expect(foreign instanceof TeamspeakError).toBe(true);
    expect(new Error("plain") instanceof FileTransferError).toBe(false);
  });

  it("freezes FileTransferStage constants", () => {
    expect(Object.isFrozen(FileTransferStage)).toBe(true);
    expect(FileTransferStage.Dial).toBe("dial");
    expect(FileTransferStage.Transfer).toBe("transfer");
  });
});

describe("md5Hex (pure JS RFC 1321)", () => {
  const enc = new TextEncoder();

  it("matches official RFC 1321 test vectors", () => {
    const vectors: ReadonlyArray<readonly [string, string]> = [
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
    ];
    for (const [input, expected] of vectors) {
      expect(md5Hex(enc.encode(input))).toBe(expected);
    }
  });

  it("matches node:crypto across block boundaries and subarrays with non-zero byteOffset", () => {
    for (const len of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1024, 65_537]) {
      const backing = new Uint8Array(len + 17);
      for (let i = 0; i < backing.length; i++) backing[i] = (i * 37 + len) & 0xff;
      const slice = backing.subarray(7, 7 + len);
      const expected = createHash("md5").update(slice).digest("hex");
      expect(md5Hex(slice)).toBe(expected);
    }
  });
});

describe("listFiles and getFileInfo", () => {
  it("lists entries, normalizes leading slashes, handles empty dirs (1281), and reads TS3/TS6 timestamps", async () => {
    const { client, lines } = recording(
      [
        dir("sub"),
        file("ts3.txt", 12, "1700000000"),
        file("ts6-ms.txt", 34, "1700000000000"),
        file("ts6-ns.txt", 56, "1700000000000000000"),
        file("zero.txt", 0, "0"),
      ],
      new ServerError(ErrorCode.DatabaseEmptyResult, "empty"),
    );

    const entries = await listFiles(client, cid, "docs", { password: "pw" });
    expect(lines[0]).toBe("ftgetfilelist cid=2 path=\\/docs cpw=HASH(pw)");
    expect(entries).toEqual([
      { name: "sub", size: 0n, modifiedAt: new Date(1_700_000_000_000), isDirectory: true },
      { name: "ts3.txt", size: 12n, modifiedAt: new Date(1_700_000_000_000), isDirectory: false },
      {
        name: "ts6-ms.txt",
        size: 34n,
        modifiedAt: new Date(1_700_000_000_000),
        isDirectory: false,
      },
      {
        name: "ts6-ns.txt",
        size: 56n,
        modifiedAt: new Date(1_700_000_000_000),
        isDirectory: false,
      },
      { name: "zero.txt", size: 0n, modifiedAt: undefined, isDirectory: false },
    ]);

    expect(await listFiles(client, cid, "/empty")).toEqual([]);
  });

  it("reads file info and throws NoDataError when the server sends no rows", async () => {
    const { client, lines } = recording(
      [{ name: "/a.bin", size: "42", datetime: "1700000000000000000" }],
      [],
    );
    const info = await getFileInfo(client, cid, "a.bin", { password: "secret" });
    expect(lines[0]).toBe("ftgetfileinfo cid=2 name=\\/a.bin cpw=HASH(secret)");
    expect(info).toEqual({
      name: "/a.bin",
      size: 42n,
      modifiedAt: new Date(1_700_000_000_000),
      isDirectory: false,
    });
    await expect(getFileInfo(client, cid, "missing")).rejects.toBeInstanceOf(NoDataError);
  });
});

describe("listFilesRecursive", () => {
  const tree = {
    "/": [dir("docs"), file("root.txt", 5), dir("empty")],
    "/docs": [file("a.txt", 10), dir("deep")],
    "/docs/deep": [file("b.txt", 20)],
    "/empty": [],
  };

  it("lists every entry with its full path, a directory before what it holds", async () => {
    const { client } = area(tree);
    const entries = await listFilesRecursive(client, cid, "/");
    expect(entries.map((e) => [e.path, e.isDirectory, e.size])).toEqual([
      ["/docs", true, 0n],
      ["/docs/a.txt", false, 10n],
      ["/docs/deep", true, 0n],
      ["/docs/deep/b.txt", false, 20n],
      ["/root.txt", false, 5n],
      ["/empty", true, 0n],
    ]);
    expect(entries[1]).toMatchObject({ name: "a.txt", modifiedAt: new Date(1_700_000_000_000) });
  });

  it("starts anywhere, with or without leading and trailing slashes", async () => {
    const { client } = area(tree);
    for (const start of ["/docs", "docs", "/docs/"]) {
      const entries = await listFilesRecursive(client, cid, start);
      expect(entries.map((e) => e.path)).toEqual(["/docs/a.txt", "/docs/deep", "/docs/deep/b.txt"]);
    }
  });

  it("honours maxDepth: a directory at the bound is listed, not entered", async () => {
    const { client, asked } = area(tree);
    expect(
      (await listFilesRecursive(client, cid, "/", { maxDepth: 1 })).map((e) => e.path),
    ).toEqual(["/docs", "/root.txt", "/empty"]);
    expect(asked.map((a) => a.path)).toEqual(["/"]);

    const two = await listFilesRecursive(client, cid, "/", { maxDepth: 2 });
    expect(two.map((e) => e.path)).toEqual([
      "/docs",
      "/docs/a.txt",
      "/docs/deep",
      "/root.txt",
      "/empty",
    ]);
  });

  it("forwards password, signal, and timeoutMs without leaking maxDepth", async () => {
    const { client, asked } = area(tree);
    const { signal } = new AbortController();
    await listFilesRecursive(client, cid, "/", {
      password: "pw",
      signal,
      timeoutMs: 9,
      maxDepth: 6,
    });
    expect(asked).toHaveLength(4);
    for (const call of asked) {
      expect(call.cpw).toBe("pw");
      expect(call.options).toEqual({ signal, timeoutMs: 9 });
    }
  });

  it("refuses non-positive-integer maxDepth and ends at the first error", async () => {
    const { client } = area(tree);
    for (const maxDepth of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(listFilesRecursive(client, cid, "/", { maxDepth })).rejects.toThrow(RangeError);
    }
    await expect(listFilesRecursive(client, cid, "/missing")).rejects.toMatchObject({ code: 2051 });
  });

  it("returns empty for an empty directory", async () => {
    const { client } = area(tree);
    expect(await listFilesRecursive(client, cid, "/empty")).toEqual([]);
  });
});

describe("directory, delete, rename, stop, listActive, and init commands", () => {
  it("creates directories, deletes single/multiple/empty paths, and renames within or across channels", async () => {
    const { client, lines } = recording([], [], [], [], [], [], [], []);
    await createDirectory(client, cid, "nested", { password: "p1" });
    await createDirectory(client, cid, "plain");
    await deleteFile(client, cid, []);
    await deleteFile(client, cid, "one.txt");
    await deleteFile(client, cid, ["/a.txt", "b.txt"], { password: "p2" });
    await renameFile(client, cid, "old.txt", "new.txt");
    await renameFile(client, cid, "old.txt", "new.txt", {
      password: "p3",
      targetChannelID: asChannelID(0n),
    });
    await renameFile(client, cid, "old.txt", "/moved.txt", {
      password: "p3",
      targetChannelID: asChannelID(5n),
      targetChannelPassword: "p4",
    });
    await renameFile(client, cid, "old.txt", "/moved2.txt", {
      targetChannelID: asChannelID(5n),
      onSent: () => {},
    });

    expect(lines).toEqual([
      "ftcreatedir cid=2 dirname=\\/nested cpw=HASH(p1)",
      "ftcreatedir cid=2 dirname=\\/plain cpw=",
      "ftdeletefile cid=2 cpw= name=\\/one.txt",
      "ftdeletefile cid=2 cpw=HASH(p2) name=\\/a.txt|name=\\/b.txt",
      "ftrenamefile cid=2 oldname=\\/old.txt newname=\\/new.txt cpw=",
      "ftrenamefile cid=2 oldname=\\/old.txt newname=\\/new.txt cpw=HASH(p3)",
      "ftrenamefile cid=2 oldname=\\/old.txt newname=\\/moved.txt cpw=HASH(p3) tcid=5 tcpw=HASH(p4)",
      "ftrenamefile cid=2 oldname=\\/old.txt newname=\\/moved2.txt cpw= tcid=5 tcpw=",
    ]);
  });

  it("stops transfers and lists active transfers", async () => {
    const { client, lines } = recording(
      [],
      [],
      [
        {
          clid: "7",
          path: "/docs",
          name: "big.bin",
          size: "1000",
          sizedone: "400",
          clientftfid: "12",
          serverftfid: "34",
          sender: "1",
          status: "2",
          current_speed: "500.5",
          average_speed: "250.25",
          runtime: "3",
        },
      ],
      new ServerError(ErrorCode.DatabaseEmptyResult, "empty"),
    );

    await stopFileTransfer(client, asServerFileTransferID(9));
    await stopFileTransfer(client, asServerFileTransferID(9), { removePartialFile: true });
    expect(lines.slice(0, 2)).toEqual([
      "ftstop serverftfid=9 delete=0",
      "ftstop serverftfid=9 delete=1",
    ]);

    const active = await listActiveTransfers(client);
    expect(active).toEqual([
      {
        clientID: 7,
        path: "/docs",
        name: "big.bin",
        size: 1000n,
        sizeDone: 400n,
        clientFileTransferID: 12,
        serverFileTransferID: 34,
        sender: "1",
        status: 2,
        currentSpeed: 500.5,
        averageSpeed: 250.25,
        runtimeMs: 3000,
      },
    ]);
    expect(await listActiveTransfers(client)).toEqual([]);
  });

  it("negotiates uploads and downloads with unique clientftfid and rejects missing ftkey", async () => {
    const { client, requests } = recording(
      [{ ftkey: "K1", port: "30033", seekpos: "10", clientftfid: "1", serverftfid: "5" }],
      [{ ftkey: "K2", port: "30033", size: "99", clientftfid: "2", serverftfid: "6" }],
      [{ port: "30033" }],
      [],
    );

    const up = await initFileUpload(client, cid, "a.bin", 100n, {
      password: "pw",
      resume: true,
    });
    expect(up).toEqual({
      fileTransferKey: "K1",
      port: 30033,
      size: 100n,
      seekPosition: 10n,
      clientFileTransferID: 1,
      serverFileTransferID: 5,
    });

    const down = await initFileDownload(client, cid, "a.bin", {
      seekPosition: 20n,
    });
    expect(down).toEqual({
      fileTransferKey: "K2",
      port: 30033,
      size: 99n,
      seekPosition: 20n,
      clientFileTransferID: 2,
      serverFileTransferID: 6,
    });

    const upId = Object.fromEntries(requests[0]!.params ?? [])["clientftfid"];
    const downId = Object.fromEntries(requests[1]!.params ?? [])["clientftfid"];
    expect(upId).not.toBe(downId);
    expect(Object.fromEntries(requests[0]!.params ?? [])["proto"]).toBe(0);
    expect(Object.fromEntries(requests[1]!.params ?? [])["proto"]).toBe(0);

    await expect(initFileUpload(client, cid, "b.bin", 1n)).rejects.toBeInstanceOf(NoDataError);
    await expect(initFileDownload(client, cid, "b.bin")).rejects.toBeInstanceOf(NoDataError);
  });
});

describe("classic channel-0 avatar and icon paths and removal", () => {
  it("formats classicAvatarPath and classicIconPath with leading slash", () => {
    expect(classicAvatarPath(asUID("KqXRNkJgnzjGFbp0GTCPJN1ODJY="))).toBe(
      "/avatar_ckkfnbdgecgajpdimgbflkhebjdaipcenneoamjg",
    );
    expect(classicAvatarPath("HYqkXu981igdjfxleVv2aYOmdkdumh2pFrkTSLRHG5k=")).toBe(
      "/avatar_bnikkefoophmngcibninpmgfhjflpggjidkghgehgojkbnkjbgljbdeileehbljj",
    );
    expect(() => classicAvatarPath("")).toThrow(TypeError);
    expect(classicIconPath(asIconID(3009859579))).toBe("/icon_3009859579");
  });

  it("removes avatar (true, false on 2054, rethrow others) and removes icon", async () => {
    const controller = new AbortController();
    const onSent = () => {};
    const { client, lines, seenOptions } = recording(
      [],
      new ServerError(ErrorCode.FileInvalidPath, "invalid file path"),
      new ServerError(ErrorCode.PermissionsClientInsufficient, "insufficient"),
      [],
    );

    expect(await removeAvatar(client, { signal: controller.signal, timeoutMs: 2500, onSent })).toBe(
      true,
    );
    expect(lines[0]).toBe("ftdeletefile cid=0 cpw= name=\\/avatar_");
    expect(seenOptions[0]).toEqual({ signal: controller.signal, timeoutMs: 2500, onSent });

    expect(await removeAvatar(client)).toBe(false);
    await expect(removeAvatar(client)).rejects.toMatchObject({
      code: ErrorCode.PermissionsClientInsufficient,
    });

    await removeIcon(client, asIconID(5));
    expect(lines[3]).toBe("ftdeletefile cid=0 cpw= name=\\/icon_5");
  });
});
