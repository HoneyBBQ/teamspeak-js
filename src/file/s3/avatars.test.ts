import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ServerFamily,
  asIconID,
  asUID,
  avatarFileName,
  iconFileName,
  iconIDOf,
} from "@honeybbq/teamspeak";
import type { CommandRequest } from "@honeybbq/teamspeak";
import {
  S3CommandName,
  S3TransferError,
  S3UnsupportedError,
  downloadS3Avatar,
  downloadS3Icon,
  removeS3Avatar,
  removeS3Icon,
  s3AvatarPath,
  s3IconPath,
  uploadS3Avatar,
  uploadS3Icon,
} from "./index.js";
import type { S3AvatarClient } from "./index.js";

const UID_VALUE = asUID("PRXMsRKr0VFxsQFFqTrrMvXuA4xBp2+cyd0c5IR64A0=");
const URL_ = "https://teamspeak.s3.example/0123/0/x?X-Amz-Signature=secret";
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** A TeamSpeak 6 server with S3 that answers by command name. */
function server(extensions: readonly string[] = ["s3"]) {
  const sent: CommandRequest[] = [];
  const client: S3AvatarClient = {
    uid: UID_VALUE,
    serverCapabilities: {
      family: ServerFamily.TS6,
      version: "6.0.0-beta14 [Build: 1790080330]",
      extensions,
    },
    send: async (request: CommandRequest) => {
      sent.push(request);
      if (request.command === S3CommandName.GetPresignedURL) {
        const key = request.rows?.[1]?.find(([k]) => k === "key")?.[1];
        return [{ notify_presigned_urls: "", url: URL_, key: String(key) }];
      }
      if (request.command.startsWith("s3ft_")) return [{ success: "1" }];
      return [];
    },
  };
  return { client, sent };
}

function storage(...responses: Response[]) {
  const methods: string[] = [];
  const fetch = (async (_: unknown, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    return responses.shift() ?? new Response(null, { status: 200 });
  }) as typeof globalThis.fetch;
  return { fetch, methods };
}

const presignedKey = (r: CommandRequest) => r.rows?.[1]?.find(([k]) => k === "key")?.[1];
const presignedVerb = (r: CommandRequest) => r.rows?.[1]?.find(([k]) => k === "verb")?.[1];

describe("S3 channel-0 asset paths", () => {
  it("builds channel-0 avatar paths at the root from avatarFileName", () => {
    expect(s3AvatarPath("KqXRNkJgnzjGFbp0GTCPJN1ODJY=")).toBe(
      "/avatar_ckkfnbdgecgajpdimgbflkhebjdaipcenneoamjg",
    );
    expect(s3AvatarPath(UID_VALUE)).toBe(`/${avatarFileName(UID_VALUE)}`);
    expect(() => s3AvatarPath("")).toThrow(TypeError);
    expect(() => s3AvatarPath("not base64!")).toThrow(TypeError);
  });

  it("builds channel-0 icon paths under /icons/ from iconFileName", () => {
    const id = asIconID(3009859579);
    expect(s3IconPath(id)).toBe("/icons/icon_3009859579");
    expect(s3IconPath(id)).toBe(`/icons/${iconFileName(id)}`);
  });
});

describe("uploadS3Avatar", () => {
  it("uploads under the client's avatar name in channel 0, completes it and sets the MD5 flag", async () => {
    const { client, sent } = server();
    const { fetch } = storage();
    const data = new Uint8Array([1, 2, 3]);
    const md5 = await uploadS3Avatar(client, data, { fetch });

    expect(md5).toBe(createHash("md5").update(data).digest("hex"));
    expect(sent.map((r) => r.command)).toEqual([
      S3CommandName.GetPresignedURL,
      S3CommandName.UploadDoneNotification,
      "clientupdate",
    ]);
    expect(sent[0]?.params?.[0]).toEqual(["chid", 0n]);
    expect(presignedKey(sent[0]!)).toBe(`/${avatarFileName(UID_VALUE)}`);
    expect(sent[1]?.params?.[0]).toEqual(["chid", 0n]);
    expect(sent[2]?.params).toContainEqual(["client_flag_avatar", md5]);
  });

  it("is refused before sending without the extension", async () => {
    const { client, sent } = server(["FILETIME"]);
    await expect(uploadS3Avatar(client, new Uint8Array(1))).rejects.toBeInstanceOf(
      S3UnsupportedError,
    );
    expect(sent).toEqual([]);
  });
});

describe("downloadS3Avatar", () => {
  it("reads the avatar of a unique id from channel 0", async () => {
    const { client, sent } = server();
    const { fetch } = storage(new Response("png"));
    const bytes = await downloadS3Avatar(client, UID_VALUE, { fetch });
    expect(dec(bytes!)).toBe("png");
    expect(presignedKey(sent[0]!)).toBe(`/${avatarFileName(UID_VALUE)}`);
  });

  it("answers undefined for one the storage does not have", async () => {
    const { client } = server();
    const { fetch } = storage(
      new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }),
    );
    expect(await downloadS3Avatar(client, UID_VALUE, { fetch })).toBeUndefined();
  });

  it("passes on any other failure", async () => {
    const { client } = server();
    const { fetch } = storage(new Response("", { status: 403 }));
    await expect(downloadS3Avatar(client, UID_VALUE, { fetch })).rejects.toBeInstanceOf(
      S3TransferError,
    );
  });
});

describe("removeS3Avatar", () => {
  it("deletes the client's own avatar, then empties the flag", async () => {
    const { client, sent } = server();
    await removeS3Avatar(client);
    expect(sent.map((r) => r.command)).toEqual([S3CommandName.DeleteFile, "clientupdate"]);
    expect(sent[0]?.params).toEqual([
      ["chid", 0n],
      ["chpw", ""],
      ["key", `/${avatarFileName(UID_VALUE)}`],
    ]);
    expect(sent[1]?.params).toContainEqual(["client_flag_avatar", ""]);
  });
});

describe("S3 icons", () => {
  it("uploads under /icons/icon_<id> in channel 0 and returns its CRC-32", async () => {
    const { client, sent } = server();
    const { fetch } = storage();
    const data = new Uint8Array([9, 8, 7]);
    const id = await uploadS3Icon(client, data, { fetch });
    expect(id).toBe(iconIDOf(data));
    expect(sent[0]?.params?.[0]).toEqual(["chid", 0n]);
    expect(presignedKey(sent[0]!)).toBe(`/icons/icon_${id}`);
    expect(presignedVerb(sent[0]!)).toBe("PUT");
    expect(sent[1]?.params?.[0]).toEqual(["chid", 0n]);
    expect(sent.map((r) => r.command)).toEqual([
      S3CommandName.GetPresignedURL,
      S3CommandName.UploadDoneNotification,
    ]);
  });

  it("downloads an icon from /icons/icon_<id>, undefined on 404, and rethrows other errors", async () => {
    const { client, sent } = server();
    const { fetch } = storage(
      new Response("ico"),
      new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }),
      new Response("", { status: 403 }),
    );
    expect(dec((await downloadS3Icon(client, asIconID(5), { fetch }))!)).toBe("ico");
    expect(await downloadS3Icon(client, asIconID(6), { fetch })).toBeUndefined();
    await expect(downloadS3Icon(client, asIconID(7), { fetch })).rejects.toBeInstanceOf(
      S3TransferError,
    );
    expect(sent[0]?.params?.[0]).toEqual(["chid", 0n]);
    expect(presignedKey(sent[0]!)).toBe("/icons/icon_5");
    expect(presignedVerb(sent[0]!)).toBe("GET");
    expect(presignedKey(sent[1]!)).toBe("/icons/icon_6");
    expect(presignedKey(sent[2]!)).toBe("/icons/icon_7");
  });

  it("deletes an icon's file at /icons/icon_<id> in channel 0", async () => {
    const { client, sent } = server();
    await removeS3Icon(client, asIconID(5));
    expect(sent[0]?.params).toEqual([
      ["chid", 0n],
      ["chpw", ""],
      ["key", "/icons/icon_5"],
    ]);
  });
});
