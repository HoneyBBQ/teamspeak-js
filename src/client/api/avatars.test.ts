import { createHash } from "node:crypto";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import {
  ErrorCode,
  ServerError,
  asIconID,
  asUID,
  avatarFileName,
  iconIDOf,
} from "@honeybbq/teamspeak";
import type {
  CommandOptions,
  CommandRequest,
  FileDownloadInfo,
  FileUploadInfo,
} from "@honeybbq/teamspeak";
import type { Client } from "../client.js";
import { FileTransferError } from "../errors.js";
import type { FileTransferOptions } from "../transfer.js";
import { downloadAvatar, downloadIcon, uploadAvatar, uploadIcon } from "./avatars.js";

const UID_ = asUID("KqXRNkJgnzjGFbp0GTCPJN1ODJY=");
const KEY = "KEY-0123456789abcdef";

const negotiated = (extra: Record<string, string> = {}) => [
  {
    clientftfid: "1",
    serverftfid: "9",
    ftkey: KEY,
    port: "30033",
    ...extra,
  },
];

const held = (size: number) => [{ name: "f", size: String(size), datetime: "0", type: "1" }];

function fakeClient(
  replies: Array<Array<Record<string, string>> | Error>,
  downloadChunks: Uint8Array[] = [],
) {
  const sent: CommandRequest[] = [];
  const sentOptions: Array<CommandOptions | undefined> = [];
  const uploadedChunks: number[] = [];
  let transferOptions: Pick<FileTransferOptions, "signal" | "idleTimeoutMs" | "trace"> | undefined;

  const client = {
    uid: UID_,
    host: "voice.example",
    send: async (request: CommandRequest, options?: CommandOptions) => {
      sent.push(request);
      sentOptions.push(options);
      options?.onSent?.();
      const reply = replies.shift() ?? [];
      if (reply instanceof Error) throw reply;
      return reply;
    },
    uploadFileData: async (
      _host: string,
      info: FileUploadInfo,
      data: Readable,
      options?: Pick<FileTransferOptions, "signal" | "idleTimeoutMs" | "trace">,
    ) => {
      transferOptions = options;
      const total = Number(info.size);
      let bytes = 0;
      for await (const chunk of data) {
        const len = (chunk as Uint8Array).byteLength;
        uploadedChunks.push(len);
        bytes += len;
        options?.trace?.progress?.({ bytes, total });
      }
    },
    downloadFileData: async (
      _host: string,
      _info: FileDownloadInfo,
      dest: Writable,
      options?: Pick<FileTransferOptions, "signal" | "idleTimeoutMs" | "trace">,
    ) => {
      transferOptions = options;
      await pipeline(Readable.from(downloadChunks), dest, { end: false });
    },
  } as unknown as Client;

  return {
    client,
    sent,
    sentOptions,
    uploadedChunks,
    getTransferOptions: () => transferOptions,
  };
}

describe("uploadAvatar and uploadIcon", () => {
  it("slices an avatar into 64 KiB chunks, verifies stored size, sets the flag and forwards options", async () => {
    const size = 150 * 1024;
    const data = new Uint8Array(size).fill(7);
    const md5 = createHash("md5").update(data).digest("hex");
    const { client, sent, sentOptions, uploadedChunks, getTransferOptions } = fakeClient([
      negotiated({ seekpos: "0" }),
      held(size),
      [],
    ]);

    const controller = new AbortController();
    let onSentCalls = 0;
    const progress: number[] = [];
    const result = await uploadAvatar(client, data, {
      signal: controller.signal,
      timeoutMs: 3210,
      idleTimeoutMs: 9000,
      onSent: () => {
        onSentCalls++;
      },
      trace: { progress: (p) => progress.push(p.bytes) },
    });

    expect(result).toBe(md5);
    expect(uploadedChunks).toEqual([65_536, 65_536, size - 131_072]);
    expect(progress).toEqual([65_536, 131_072, size]);
    expect(sent.map((r) => r.command)).toEqual(["ftinitupload", "ftgetfileinfo", "clientupdate"]);
    expect(Object.fromEntries(sent[1]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: `/${avatarFileName(UID_)}`,
    });
    expect(onSentCalls).toBe(3);
    for (const opt of sentOptions) {
      expect(opt?.signal).toBe(controller.signal);
      expect(opt?.timeoutMs).toBe(3210);
    }
    expect(getTransferOptions()?.idleTimeoutMs).toBe(9000);
    expect(getTransferOptions()?.signal).toBe(controller.signal);
  });

  it("slices an icon into 64 KiB chunks, verifies stored size and forwards options", async () => {
    const size = 130 * 1024;
    const data = new Uint8Array(size).fill(3);
    const { client, sent, uploadedChunks } = fakeClient([negotiated({ seekpos: "0" }), held(size)]);

    let onSentCalls = 0;
    const id = await uploadIcon(client, data, {
      timeoutMs: 1200,
      onSent: () => {
        onSentCalls++;
      },
    });

    expect(id).toBe(iconIDOf(data));
    expect(uploadedChunks).toEqual([65_536, 65_536, size - 131_072]);
    expect(sent.map((r) => r.command)).toEqual(["ftinitupload", "ftgetfileinfo"]);
    expect(Object.fromEntries(sent[0]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: `/icon_${id}`,
    });
    expect(Object.fromEntries(sent[1]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: `/icon_${id}`,
    });
    expect(onSentCalls).toBe(2);
  });
});

describe("downloadAvatar and downloadIcon", () => {
  it("returns the bytes of an avatar and undefined when absent (2051 or 2054)", async () => {
    const ok = fakeClient([negotiated({ size: "3" })], [new Uint8Array([1, 2, 3])]);
    expect(await downloadAvatar(ok.client, UID_)).toEqual(new Uint8Array([1, 2, 3]));

    const missingTs6 = fakeClient([new ServerError(ErrorCode.FileNotFound, "not found")]);
    expect(await downloadAvatar(missingTs6.client, UID_)).toBeUndefined();

    const missingTs3 = fakeClient([new ServerError(ErrorCode.FileInvalidPath, "invalid path")]);
    expect(await downloadIcon(missingTs3.client, asIconID(9))).toBeUndefined();
    expect(Object.fromEntries(missingTs3.sent[0]!.params ?? [])).toMatchObject({
      cid: 0n,
      name: "/icon_9",
    });
  });

  it("refuses a download whose negotiated size exceeds maxSize and stops the transfer", async () => {
    const { client, sent } = fakeClient([negotiated({ size: "11" }), []]);
    await expect(downloadAvatar(client, UID_, { maxSize: 10 })).rejects.toBeInstanceOf(
      FileTransferError,
    );
    expect(sent.map((r) => r.command)).toEqual(["ftinitdownload", "ftstop"]);
    await expect(downloadIcon(client, asIconID(1), { maxSize: -1 })).rejects.toBeInstanceOf(
      RangeError,
    );
  });

  it("refuses a download stream that delivers more bytes than maxSize allows", async () => {
    const { client } = fakeClient(
      [negotiated({ size: "4" })],
      [new Uint8Array(3), new Uint8Array(3)],
    );
    await expect(downloadIcon(client, asIconID(1), { maxSize: 4 })).rejects.toBeInstanceOf(
      FileTransferError,
    );
  });
});
