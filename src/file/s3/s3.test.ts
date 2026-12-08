import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  NoDataError,
  ServerError,
  ServerFamily,
  asChannelID,
  fromNodeWritable,
} from "@honeybbq/teamspeak";
import type { ByteSink, CommandOptions, CommandRequest } from "@honeybbq/teamspeak";
import { getVoiceResponse } from "../../core/internal.js";
import {
  S3CommandName,
  S3NotificationName,
  S3TransferError,
  S3UnsupportedError,
  completeS3FileUpload,
  deleteS3File,
  downloadS3File,
  downloadS3FileData,
  initS3FileDownload,
  initS3FileUpload,
  listS3Files,
  renameS3File,
  renameS3Files,
  uploadS3File,
  uploadS3FileData,
} from "./index.js";
import type { S3CapableClient } from "./index.js";

const CID = asChannelID(2);
const SECRET = "super-secret-amz-sig";
const URL_ = `https://teamspeak.s3.example/0123/2/a.txt?X-Amz-Signature=${SECRET}`;
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** A connected TeamSpeak 6 server that names `extensions`, answering each command with the next reply. */
function server(
  extensions: readonly string[],
  ...replies: Array<Array<Record<string, string>> | Error>
) {
  const sent: CommandRequest[] = [];
  const client: S3CapableClient = {
    serverCapabilities: {
      family: ServerFamily.TS6,
      version: "6.0.0-beta13.1 [Build: 1790080330]",
      extensions,
    },
    send: async (request: CommandRequest, options?: CommandOptions) => {
      sent.push(request);
      options?.onSent?.();
      const reply = replies.shift() ?? [];
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { client, sent };
}

const s3Server = (...replies: Array<Array<Record<string, string>> | Error>) =>
  server(["FILETIME", "STREAM_P2P", "s3"], ...replies);

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Uint8Array;
  readonly credentials: RequestInit["credentials"];
  readonly redirect: RequestInit["redirect"];
}

/** A fetch that records each request (including init security flags) and answers with the next response. */
function storage(...responses: Array<Response | Error>) {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const body =
      request.body === null ? new Uint8Array(0) : new Uint8Array(await request.arrayBuffer());
    seen.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body,
      credentials: init?.credentials,
      redirect: init?.redirect,
    });
    const next = responses.shift() ?? new Response(null, { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as typeof globalThis.fetch;
  return { fetch, seen };
}

const s3Error = (status: number, code: string) =>
  new Response(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>m</Message></Error>`, {
    status,
  });

const presigned = (key: string, url = URL_) => [
  { notify_presigned_urls: "", return_code: "2", url, key },
];

/** A Web WritableStream that records chunks and tracks close state. */
function collector() {
  const chunks: Uint8Array[] = [];
  let closed = false;
  const dest: ByteSink = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(new Uint8Array(chunk));
    },
    close() {
      closed = true;
    },
  });
  const bytes = (): Uint8Array => {
    const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  };
  return { dest, bytes, isClosed: () => closed };
}

function webStream(chunks: ReadonlyArray<Uint8Array | Error>): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      const next = chunks[index++]!;
      if (next instanceof Error) {
        controller.error(next);
        return;
      }
      controller.enqueue(next);
    },
  });
}

async function* asyncBytes(chunks: ReadonlyArray<Uint8Array | Error>): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    if (chunk instanceof Error) throw chunk;
    yield chunk;
  }
}

describe("the server's S3 extension", () => {
  it("is required before anything is sent", async () => {
    const { client, sent } = server(["FILETIME", "STREAM_P2P"]);
    await expect(initS3FileUpload(client, CID, "/a", 1n)).rejects.toBeInstanceOf(
      S3UnsupportedError,
    );
    await expect(listS3Files(client, CID)).rejects.toBeInstanceOf(S3UnsupportedError);
    await expect(deleteS3File(client, CID, "/a")).rejects.toBeInstanceOf(S3UnsupportedError);
    expect(sent).toEqual([]);
  });

  it("is reported with what the server named", async () => {
    const { client } = server(["FILETIME"]);
    const error = await initS3FileDownload(client, CID, "/a").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(S3UnsupportedError);
    expect((error as S3UnsupportedError).extensions).toEqual(["FILETIME"]);
    expect((error as S3UnsupportedError).family).toBe("ts6");
    expect((error as Error).message).toContain("names FILETIME");
  });
});

describe("initS3FileUpload", () => {
  it("names the channel on the first row, the file on a row of its own, and attaches its ResponseSpec", async () => {
    const { client, sent } = s3Server(presigned("/dir/a.txt"));
    const info = await initS3FileUpload(client, CID, "dir/a.txt", 5n, { password: "pw" });

    expect(sent).toEqual([
      {
        command: S3CommandName.GetPresignedURL,
        params: [
          ["chid", CID],
          ["chpw", "pw"],
        ],
        rows: [
          [],
          [
            ["key", "/dir/a.txt"],
            ["verb", "PUT"],
            ["length", 5n],
          ],
        ],
        passwords: ["chpw"],
      },
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: { notifications: [S3NotificationName.PresignedURLs], key: "return_code" },
    });
    expect(info).toEqual({ channelID: CID, path: "/dir/a.txt", size: 5n, url: URL_ });
  });

  it("takes the path the server confirmed", async () => {
    const { client } = s3Server(presigned("/confirmed.txt"));
    expect((await initS3FileUpload(client, CID, "/a.txt", 1n)).path).toBe("/confirmed.txt");
  });

  it("throws a NoDataError for an answer without a URL", async () => {
    const { client } = s3Server([{ notify_presigned_urls: "", return_code: "2" }]);
    await expect(initS3FileUpload(client, CID, "/a", 1n)).rejects.toBeInstanceOf(NoDataError);
  });

  it("passes a refusal on as the server sent it", async () => {
    const { client } = s3Server(new ServerError(2049, "invalid file permissions"));
    await expect(initS3FileUpload(client, CID, "/a", 1n)).rejects.toMatchObject({ code: 2049 });
  });

  it("refuses a negative size", async () => {
    const { client, sent } = s3Server();
    await expect(initS3FileUpload(client, CID, "/a", -1n)).rejects.toBeInstanceOf(RangeError);
    expect(sent).toEqual([]);
  });

  it.each([
    ["/", "names no file"],
    ["/dir/", "names no file"],
    ["/a//b", "empty segment"],
    ["//a", "empty segment"],
    ["/a/./b", '"." segment'],
    ["/a/../b", '".." segment'],
    ["..", '".." segment'],
    ["/tab\there", "control character"],
    ["/del\u007f", "control character"],
  ])("refuses the path %j, which no URL carries as signed", async (path, why) => {
    const { client, sent } = s3Server();
    const error = await initS3FileUpload(client, CID, path, 1n).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(why);
    expect(sent).toEqual([]);
  });

  it.each(["/a b.txt", "/ü€.txt", "/a+b#c?d&e=f;g|h.txt", "/a\\b.txt", "/a%20b.txt"])(
    "takes the path %j, which the server encodes",
    async (path) => {
      const { client, sent } = s3Server(presigned(path));
      await initS3FileUpload(client, CID, path, 1n);
      expect(sent[0]?.rows?.[1]?.[0]).toEqual(["key", path]);
    },
  );
});

describe("initS3FileDownload", () => {
  it("asks for a GET of length 0 with its ResponseSpec attached", async () => {
    const { client, sent } = s3Server(presigned("/a.txt"));
    const info = await initS3FileDownload(client, CID, "/a.txt");
    expect(sent[0]?.rows?.[1]).toEqual([
      ["key", "/a.txt"],
      ["verb", "GET"],
      ["length", 0n],
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: { notifications: [S3NotificationName.PresignedURLs], key: "return_code" },
    });
    expect(info).toEqual({ channelID: CID, path: "/a.txt", url: URL_ });
  });
});

describe("completeS3FileUpload", () => {
  const info = { channelID: CID, path: "/a.txt", size: 1n, url: URL_ };

  it("names the channel alone and attaches endsCommand ResponseSpec", async () => {
    const { client, sent } = s3Server([{ success: "1", return_code: "3" }]);
    let sentNotified = false;
    await completeS3FileUpload(client, info, {
      password: "pw",
      etag: '"etag-1"',
      onSent: () => {
        sentNotified = true;
      },
    });
    expect(sent).toEqual([
      {
        command: S3CommandName.UploadDoneNotification,
        params: [
          ["chid", CID],
          ["chpw", "pw"],
        ],
        passwords: ["chpw"],
      },
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: {
        notifications: [S3NotificationName.UploadDone],
        key: "return_code",
        endsCommand: true,
      },
    });
    expect(sentNotified).toBe(true);
  });

  it("reports a server that could not reach its storage", async () => {
    const { client } = s3Server([{ success: "0", return_code: "3" }]);
    const error = await completeS3FileUpload(client, info).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as S3TransferError).status).toBeUndefined();
  });

  it("throws a NoDataError for an answer without success", async () => {
    const { client } = s3Server([]);
    await expect(completeS3FileUpload(client, info)).rejects.toBeInstanceOf(NoDataError);
  });
});

describe("deleteS3File", () => {
  it("names one file and attaches endsCommand ResponseSpec", async () => {
    const { client, sent } = s3Server([{ success: "1", return_code: "4" }]);
    await deleteS3File(client, CID, "a.txt");
    expect(sent).toEqual([
      {
        command: S3CommandName.DeleteFile,
        params: [
          ["chid", CID],
          ["chpw", ""],
          ["key", "/a.txt"],
        ],
        passwords: ["chpw"],
      },
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: {
        notifications: [S3NotificationName.Delete],
        key: "return_code",
        endsCommand: true,
      },
    });
  });

  it("reports a server that could not reach its storage", async () => {
    const { client } = s3Server([{ success: "0", return_code: "4" }]);
    await expect(deleteS3File(client, CID, "/a.txt")).rejects.toBeInstanceOf(S3TransferError);
  });

  it("deletes several files in one command with its ResponseSpec", async () => {
    const { client, sent } = s3Server([{ success: "1", return_code: "4" }]);
    await deleteS3File(client, CID, ["/a.txt", "dir/b.txt"], { password: "pw" });
    expect(sent).toEqual([
      {
        command: S3CommandName.DeleteFiles,
        params: [
          ["chid", CID],
          ["chpw", "pw"],
        ],
        rows: [
          [],
          [
            ["chid", CID],
            ["key", "/a.txt"],
          ],
          [
            ["chid", CID],
            ["key", "/dir/b.txt"],
          ],
        ],
        passwords: ["chpw"],
      },
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: {
        notifications: [S3NotificationName.Delete],
        key: "return_code",
        endsCommand: true,
      },
    });
  });

  it("deletes a list of one with the single command, and sends nothing for none", async () => {
    const { client, sent } = s3Server([{ success: "1", return_code: "4" }]);
    await deleteS3File(client, CID, []);
    await deleteS3File(client, CID, ["/a.txt"]);
    expect(sent.map((r) => r.command)).toEqual([S3CommandName.DeleteFile]);
  });

  it("reports a batch the server could not delete", async () => {
    const { client } = s3Server([{ success: "0", return_code: "4" }]);
    const error = await deleteS3File(client, CID, ["/a", "/b"]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as Error).message).toBe(
      "the server could not delete the 2 files from its storage",
    );
  });

  it("checks every path before sending", async () => {
    const { client, sent } = s3Server();
    await expect(deleteS3File(client, CID, ["/a", "/b/../c"])).rejects.toBeInstanceOf(TypeError);
    expect(sent).toEqual([]);
  });
});

describe("renameS3File", () => {
  it("names the old and new path with its ResponseSpec", async () => {
    const { client, sent } = s3Server([{ success: "1", return_code: "6" }]);
    await renameS3File(client, CID, "a.txt", "/dir/b.txt", { password: "pw" });
    expect(sent).toEqual([
      {
        command: S3CommandName.RenameFile,
        params: [
          ["chid", CID],
          ["chpw", "pw"],
          ["key_old", "/a.txt"],
          ["key_new", "/dir/b.txt"],
        ],
        passwords: ["chpw"],
      },
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: {
        notifications: [S3NotificationName.Rename],
        key: "return_code",
        endsCommand: true,
      },
    });
  });

  it("reports a rename the server did not do", async () => {
    const { client } = s3Server([{ success: "0", return_code: "6" }]);
    const error = await renameS3File(client, CID, "/a", "/b").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as Error).message).toBe("the server did not rename /a to /b");
  });

  it("is refused before sending without the extension", async () => {
    const { client, sent } = server(["FILETIME"]);
    await expect(renameS3File(client, CID, "/a", "/b")).rejects.toBeInstanceOf(S3UnsupportedError);
    expect(sent).toEqual([]);
  });
});

describe("renameS3Files", () => {
  it("renames several files in one command with its ResponseSpec", async () => {
    const { client, sent } = s3Server([{ success: "1", return_code: "7" }]);
    await renameS3Files(client, CID, [
      { oldPath: "/a", newPath: "/x/a" },
      { oldPath: "b", newPath: "/x/b" },
    ]);
    expect(sent).toEqual([
      {
        command: S3CommandName.RenameFiles,
        params: [
          ["chid", CID],
          ["chpw", ""],
        ],
        rows: [
          [],
          [
            ["chid", CID],
            ["key_old", "/a"],
            ["key_new", "/x/a"],
          ],
          [
            ["chid", CID],
            ["key_old", "/b"],
            ["key_new", "/x/b"],
          ],
        ],
        passwords: ["chpw"],
      },
    ]);
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: {
        notifications: [S3NotificationName.Rename],
        key: "return_code",
        endsCommand: true,
      },
    });
  });

  it("sends nothing for no renames", async () => {
    const { client, sent } = s3Server();
    await renameS3Files(client, CID, []);
    expect(sent).toEqual([]);
  });

  it("reports a batch whose last rename was not done", async () => {
    const { client } = s3Server([{ success: "0", return_code: "7" }]);
    const error = await renameS3Files(client, CID, [
      { oldPath: "/a", newPath: "/b" },
      { oldPath: "/c", newPath: "/d" },
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as Error).message).toBe(
      "the server reports that the last rename of the batch, /c to /d, was not done",
    );
  });
});

describe("listS3Files", () => {
  const list = (json: unknown) => [
    {
      notify_s3ft_file_list: "",
      b64_json: Buffer.from(JSON.stringify(json), "utf8").toString("base64"),
      return_code: "5",
    },
  ];

  it("reads every file and attaches its ResponseSpec", async () => {
    const { client, sent } = s3Server(
      list({
        contents: [
          { key: "dir/a.txt", last_modified: "2026-11-08T19:52:49.518Z", size: 2 },
          { key: "文档/top.txt", last_modified: "2026-11-08T19:52:44.960Z", size: 1 },
        ],
      }),
    );
    expect(await listS3Files(client, CID)).toEqual([
      { path: "/dir/a.txt", size: 2n, modifiedAt: new Date("2026-11-08T19:52:49.518Z") },
      { path: "/文档/top.txt", size: 1n, modifiedAt: new Date("2026-11-08T19:52:44.960Z") },
    ]);
    expect(sent[0]).toEqual({
      command: S3CommandName.ListFiles,
      params: [
        ["chid", CID],
        ["chpw", ""],
      ],
      passwords: ["chpw"],
    });
    expect(getVoiceResponse(sent[0]!)).toEqual({
      correlated: { notifications: [S3NotificationName.FileList], key: "return_code" },
    });
  });

  it("reads an empty field as no files", async () => {
    const { client } = s3Server([{ notify_s3ft_file_list: "", b64_json: "", return_code: "5" }]);
    expect(await listS3Files(client, CID)).toEqual([]);
  });

  it("throws a NoDataError for an answer without the list", async () => {
    const { client } = s3Server([]);
    await expect(listS3Files(client, CID)).rejects.toBeInstanceOf(NoDataError);
  });
});

describe("SSRF and presigned URL egress hardening", () => {
  const httpUrl = `http://internal.s3.local/bucket/a.txt?X-Amz-Signature=${SECRET}`;
  const uploadInfo = (url: string) => ({ channelID: CID, path: "/a.txt", size: 5n, url });
  const downloadInfo = (url: string) => ({ channelID: CID, path: "/a.txt", url });

  it("refuses http: presigned URLs by default without calling fetch or leaking the URL", async () => {
    const { fetch, seen } = storage();
    const uploadErr = await uploadS3FileData(uploadInfo(httpUrl), enc("hello"), { fetch }).catch(
      (e: unknown) => e,
    );
    const downloadErr = await downloadS3FileData(downloadInfo(httpUrl), collector().dest, {
      fetch,
    }).catch((e: unknown) => e);

    expect(seen).toEqual([]);
    for (const err of [uploadErr, downloadErr]) {
      expect(err).toBeInstanceOf(S3TransferError);
      expect((err as S3TransferError).status).toBeUndefined();
      expect((err as Error).message).toContain("http:");
      expect((err as Error).message).not.toContain(SECRET);
      expect((err as Error).message).not.toContain("internal.s3.local");
    }
  });

  it("allows http: presigned URLs when allowInsecureHttp is true", async () => {
    const { fetch, seen } = storage(new Response(null, { status: 200 }), new Response("hello"));
    await uploadS3FileData(uploadInfo(httpUrl), enc("hello"), { fetch, allowInsecureHttp: true });
    const sink = collector();
    await downloadS3FileData(downloadInfo(httpUrl), sink.dest, { fetch, allowInsecureHttp: true });

    expect(seen).toHaveLength(2);
    expect(seen[0]!.url).toBe(httpUrl);
    expect(dec(sink.bytes())).toBe("hello");
  });

  it.each([
    `file:///etc/passwd?secret=${SECRET}`,
    `data:text/plain,${SECRET}`,
    `ftp://storage.example/a.txt?secret=${SECRET}`,
    `javascript:alert("${SECRET}")`,
    `not a valid url ${SECRET}`,
  ])(
    "always refuses non-HTTP(S) or invalid URL %j even with allowInsecureHttp: true",
    async (url) => {
      const { fetch, seen } = storage();
      const upErr = await uploadS3FileData(uploadInfo(url), enc("hello"), {
        fetch,
        allowInsecureHttp: true,
      }).catch((e: unknown) => e);
      const dnErr = await downloadS3FileData(downloadInfo(url), collector().dest, {
        fetch,
        allowInsecureHttp: true,
      }).catch((e: unknown) => e);

      expect(seen).toEqual([]);
      for (const err of [upErr, dnErr]) {
        expect(err).toBeInstanceOf(S3TransferError);
        expect((err as Error).message).not.toContain(SECRET);
        expect((err as Error).message).not.toContain("/etc/passwd");
        expect((err as Error).message).not.toContain("storage.example");
      }
    },
  );

  it("always passes credentials: 'omit' and redirect: 'error' to fetch", async () => {
    const { fetch, seen } = storage(new Response(null, { status: 200 }), new Response("hello"));
    await uploadS3FileData(uploadInfo(URL_), enc("hello"), { fetch });
    await downloadS3FileData(downloadInfo(URL_), collector().dest, { fetch });

    expect(seen).toHaveLength(2);
    for (const req of seen) {
      expect(req.credentials).toBe("omit");
      expect(req.redirect).toBe("error");
    }
  });

  it.each([301, 302, 303, 307, 308])(
    "refuses a %i redirect returned by a custom fetch and never leaks Location or URL",
    async (status) => {
      const redirectResp = () =>
        new Response(null, {
          status,
          headers: { location: "http://169.254.254.254/latest/meta-data/" },
        });
      const { fetch } = storage(redirectResp(), redirectResp());
      const upErr = await uploadS3FileData(uploadInfo(URL_), enc("hello"), { fetch }).catch(
        (e: unknown) => e,
      );
      const dnErr = await downloadS3FileData(downloadInfo(URL_), collector().dest, { fetch }).catch(
        (e: unknown) => e,
      );

      for (const err of [upErr, dnErr]) {
        expect(err).toBeInstanceOf(S3TransferError);
        expect((err as S3TransferError).status).toBe(status);
        expect((err as Error).message).toContain(`HTTP ${status}`);
        expect((err as Error).message).not.toContain("169.254.254.254");
        expect((err as Error).message).not.toContain(SECRET);
      }
    },
  );

  it("blocks real HTTP 302 redirects via global fetch with zero requests to the redirect target", async () => {
    let secondHopHits = 0;
    const targetServer = createServer((_req, res) => {
      secondHopHits++;
      res.writeHead(200);
      res.end("metadata-secret");
    });
    await new Promise<void>((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
    const targetPort = (targetServer.address() as AddressInfo).port;

    const storageServer = createServer((_req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${targetPort}/latest/meta-data/` });
      res.end();
    });
    await new Promise<void>((resolve) => storageServer.listen(0, "127.0.0.1", resolve));
    const storagePort = (storageServer.address() as AddressInfo).port;

    try {
      const localUrl = `http://127.0.0.1:${storagePort}/bucket/a.txt?X-Amz-Signature=${SECRET}`;
      const err = await downloadS3FileData(downloadInfo(localUrl), collector().dest, {
        allowInsecureHttp: true,
      }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(S3TransferError);
      expect((err as Error).message).not.toContain(SECRET);
      expect((err as Error).message).not.toContain("meta-data");
      expect(secondHopHits).toBe(0);
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => storageServer.close(() => resolve())),
        new Promise<void>((resolve) => targetServer.close(() => resolve())),
      ]);
    }
  });
});

describe("uploadS3FileData", () => {
  const info = { channelID: CID, path: "/a.txt", size: 5n, url: URL_ };

  it("puts a Uint8Array (including a non-zero byteOffset view) with exact signed length", async () => {
    const { fetch, seen } = storage(new Response(null, { status: 200, headers: { ETag: '"e1"' } }));
    const backing = enc("xxhelloyy");
    const view = backing.subarray(2, 7);
    const result = await uploadS3FileData(info, view, { fetch });
    expect(result).toEqual({ etag: '"e1"' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("PUT");
    expect(seen[0]!.url).toBe(URL_);
    expect(seen[0]!.headers.get("content-length")).toBe("5");
    expect(seen[0]!.headers.get("authorization")).toBeNull();
    expect(dec(seen[0]!.body)).toBe("hello");
  });

  it("leaves etag undefined when the storage sends none", async () => {
    const { fetch } = storage(new Response(null, { status: 200 }));
    const result = await uploadS3FileData(info, enc("hello"), { fetch });
    expect(result).toEqual({ etag: undefined });
  });

  it("puts a Blob", async () => {
    const { fetch, seen } = storage();
    await uploadS3FileData(info, new Blob(["hello"]), { fetch });
    expect(dec(seen[0]!.body)).toBe("hello");
  });

  it("puts a Web ReadableStream<Uint8Array> (skipping empty chunks)", async () => {
    const { fetch, seen } = storage();
    await uploadS3FileData(info, webStream([new Uint8Array(0), enc("he"), enc("llo")]), { fetch });
    expect(seen[0]!.headers.get("content-length")).toBe("5");
    expect(dec(seen[0]!.body)).toBe("hello");
  });

  it("puts a pure JS AsyncIterable<Uint8Array>", async () => {
    const { fetch, seen } = storage();
    await uploadS3FileData(info, asyncBytes([enc("h"), enc("el"), enc("lo")]), { fetch });
    expect(seen[0]!.headers.get("content-length")).toBe("5");
    expect(dec(seen[0]!.body)).toBe("hello");
  });

  it("puts a Node Readable via AsyncIterable<Uint8Array>", async () => {
    const { fetch, seen } = storage();
    await uploadS3FileData(info, Readable.from([enc("he"), enc("llo")]), { fetch });
    expect(seen[0]!.headers.get("content-length")).toBe("5");
    expect(dec(seen[0]!.body)).toBe("hello");
  });

  it("puts an empty 0-byte streaming source", async () => {
    const { fetch, seen } = storage();
    await uploadS3FileData({ ...info, size: 0n }, webStream([]), { fetch });
    expect(seen[0]!.headers.get("content-length")).toBe("0");
    expect(seen[0]!.body.byteLength).toBe(0);
  });

  it("refuses bytes or a Blob of another size before sending", async () => {
    const { fetch, seen } = storage();
    await expect(uploadS3FileData(info, new Uint8Array(4), { fetch })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(uploadS3FileData(info, new Blob(["toolong"]), { fetch })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(seen).toEqual([]);
  });

  it.each([
    [["hey"], "ended after 3 of the declared 5 bytes"],
    [["hello!"], "more than the declared 5 bytes"],
    [["hello", "!"], "more than the declared 5 bytes"],
  ])("fails a Web ReadableStream that gives %j with S3TransferError", async (chunks, message) => {
    const { fetch } = storage();
    const error = await uploadS3FileData(info, webStream(chunks.map(enc)), { fetch }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as Error).message).toContain(message);
  });

  it("fails an AsyncIterable that yields wrong length or throws mid-stream with S3TransferError", async () => {
    const { fetch } = storage();
    const shortErr = await uploadS3FileData(info, asyncBytes([enc("hi")]), { fetch }).catch(
      (e: unknown) => e,
    );
    expect(shortErr).toBeInstanceOf(S3TransferError);
    expect((shortErr as Error).message).toContain("ended after 2 of the declared 5 bytes");

    const diskErr = new Error("EIO reading source");
    const streamErr = await uploadS3FileData(info, asyncBytes([enc("he"), diskErr]), {
      fetch,
    }).catch((e: unknown) => e);
    expect(streamErr).toBeInstanceOf(S3TransferError);
    expect((streamErr as Error).cause).toBe(diskErr);
  });

  it("reports the storage's refusal with its status and code, and never the URL", async () => {
    const { fetch } = storage(s3Error(403, "SignatureDoesNotMatch"));
    const error = await uploadS3FileData(info, new Uint8Array(5), { fetch }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(S3TransferError);
    expect(error).toMatchObject({ status: 403, code: "SignatureDoesNotMatch" });
    expect((error as Error).message).toBe(
      "the storage refused the upload of /a.txt: HTTP 403 SignatureDoesNotMatch",
    );
    expect((error as Error).message).not.toContain(SECRET);
  });

  it("reports a request that got no answer, with why as the cause", async () => {
    const cause = new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") });
    const { fetch } = storage(cause);
    const error = await uploadS3FileData(info, new Uint8Array(5), { fetch }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as S3TransferError).status).toBeUndefined();
    expect((error as Error).cause).toBe(cause);
    expect((error as Error).message).not.toContain(SECRET);
  });

  it("rejects with the signal's reason", async () => {
    const reason = new Error("stop");
    const controller = new AbortController();
    controller.abort(reason);
    const fetch = (async (_: unknown, init?: RequestInit) => {
      init?.signal?.throwIfAborted();
      return new Response(null);
    }) as typeof globalThis.fetch;
    await expect(
      uploadS3FileData(info, new Uint8Array(5), { fetch, signal: controller.signal }),
    ).rejects.toBe(reason);
  });
});

describe("downloadS3FileData", () => {
  const info = { channelID: CID, path: "/a.txt", url: URL_ };

  it("writes into a ByteSink without closing it, allowing sequential downloads", async () => {
    const { fetch, seen } = storage(new Response("hello"), new Response(" world"));
    const { dest, bytes, isClosed } = collector();

    await downloadS3FileData(info, dest, { fetch });
    expect(dest.locked).toBe(false);
    expect(isClosed()).toBe(false);

    await downloadS3FileData(info, dest, { fetch });
    expect(dest.locked).toBe(false);
    expect(isClosed()).toBe(false);
    expect(dec(bytes())).toBe("hello world");
    expect(seen[0]!.method).toBe("GET");
    expect(seen[0]!.headers.get("range")).toBeNull();
  });

  it("works with fromNodeWritable for sequential downloads without ending the Node Writable", async () => {
    const chunks: Uint8Array[] = [];
    const nodeWritable = new Writable({
      write(chunk: Uint8Array, _encoding, done) {
        chunks.push(new Uint8Array(chunk));
        done();
      },
    });
    const sink = fromNodeWritable(nodeWritable);
    const { fetch } = storage(new Response("part1-"), new Response("part2"));

    await downloadS3FileData(info, sink, { fetch });
    await downloadS3FileData(info, sink, { fetch });

    expect(nodeWritable.writableEnded).toBe(false);
    expect(sink.locked).toBe(false);
    expect(chunks.map(dec).join("")).toBe("part1-part2");
    await sink.close();
  });

  it("asks for the rest of the file from seekPosition", async () => {
    const { fetch, seen } = storage(new Response("llo", { status: 206 }));
    const { dest, bytes } = collector();
    await downloadS3FileData(info, dest, { fetch, seekPosition: 2n });
    expect(seen[0]!.headers.get("range")).toBe("bytes=2-");
    expect(dec(bytes())).toBe("llo");
  });

  it("drops bytes before seekPosition across chunk boundaries when storage ignores Range", async () => {
    const body = webStream([enc("he"), enc("l"), enc("lo")]);
    const { fetch } = storage(new Response(body, { status: 200 }));
    const { dest, bytes } = collector();
    await downloadS3FileData(info, dest, { fetch, seekPosition: 3n });
    expect(dec(bytes())).toBe("lo");
  });

  it("reports a file that is not there as a 404", async () => {
    const { fetch } = storage(s3Error(404, "NoSuchKey"));
    const error = await downloadS3FileData(info, collector().dest, { fetch }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(S3TransferError);
    expect(error).toMatchObject({ status: 404, code: "NoSuchKey" });
    expect((error as Error).message).toBe(
      "the storage refused the download of /a.txt: HTTP 404 NoSuchKey",
    );
  });

  it("takes no partial answer to a request for the whole file", async () => {
    const { fetch } = storage(new Response("x", { status: 206 }));
    await expect(downloadS3FileData(info, collector().dest, { fetch })).rejects.toMatchObject({
      status: 206,
    });
  });

  it("reports a body that broke off as S3TransferError and unlocks dest", async () => {
    const body = webStream([enc("he"), new Error("other side closed")]);
    const { fetch } = storage(new Response(body));
    const { dest } = collector();
    const error = await downloadS3FileData(info, dest, { fetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as Error).message).toBe("the download of /a.txt broke off");
    expect(dest.locked).toBe(false);
  });

  it("propagates caller sink errors directly instead of wrapping them as storage failures", async () => {
    const sinkFailure = new Error("disk full");
    const failingDest: ByteSink = new WritableStream<Uint8Array>({
      write() {
        throw sinkFailure;
      },
    });
    const { fetch } = storage(new Response("hello"));
    await expect(downloadS3FileData(info, failingDest, { fetch })).rejects.toBe(sinkFailure);
    expect(failingDest.locked).toBe(false);
  });
});

describe("uploadS3File", () => {
  it("signs, sends and completes the upload", async () => {
    const { client, sent } = s3Server(presigned("/a.txt"), [{ success: "1", return_code: "3" }]);
    const { fetch, seen } = storage();
    await uploadS3File(client, CID, "/a.txt", enc("hi"), {
      fetch,
      password: "pw",
    });
    expect(sent.map((r) => r.command)).toEqual([
      S3CommandName.GetPresignedURL,
      S3CommandName.UploadDoneNotification,
    ]);
    expect(sent[0]?.rows?.[1]?.[2]).toEqual(["length", 2n]);
    expect(dec(seen[0]!.body)).toBe("hi");
  });

  it("uploads a streaming ByteSource with options.size", async () => {
    const { client } = s3Server(presigned("/stream.bin"), [{ success: "1", return_code: "3" }]);
    const { fetch, seen } = storage();
    await uploadS3File(client, CID, "/stream.bin", asyncBytes([enc("ab"), enc("cd")]), {
      fetch,
      size: 4,
    });
    expect(dec(seen[0]!.body)).toBe("abcd");
  });

  it("needs the size of a streaming ByteSource", async () => {
    const { client, sent } = s3Server();
    await expect(uploadS3File(client, CID, "/a", webStream([]))).rejects.toBeInstanceOf(TypeError);
    await expect(
      uploadS3File(client, CID, "/a", new Uint8Array(2), { size: 3 }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      uploadS3File(client, CID, "/a", webStream([]), { size: -1 }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(sent).toEqual([]);
  });

  it("does not complete an upload the storage refused", async () => {
    const { client, sent } = s3Server(presigned("/a.txt"));
    const { fetch } = storage(s3Error(403, "AccessDenied"));
    await expect(
      uploadS3File(client, CID, "/a.txt", new Uint8Array(1), { fetch }),
    ).rejects.toBeInstanceOf(S3TransferError);
    expect(sent.map((r) => r.command)).toEqual([S3CommandName.GetPresignedURL]);
  });
});

describe("downloadS3File", () => {
  it("returns the file's bytes as a Uint8Array", async () => {
    const { client } = s3Server(presigned("/a.txt"));
    const { fetch } = storage(new Response("hello"));
    const bytes = await downloadS3File(client, CID, "/a.txt", { fetch });
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(dec(bytes)).toBe("hello");
  });

  it("writes into dest instead and returns undefined", async () => {
    const { client } = s3Server(presigned("/a.txt"));
    const { fetch } = storage(new Response("hello"));
    const { dest, bytes } = collector();
    expect(await downloadS3File(client, CID, "/a.txt", { fetch, dest })).toBeUndefined();
    expect(dec(bytes())).toBe("hello");
  });

  it("refuses a download over maxSize before reading it with S3TransferError", async () => {
    const { client } = s3Server(presigned("/a.txt"));
    const { fetch } = storage(new Response("hello", { headers: { "content-length": "5" } }));
    const error = await downloadS3File(client, CID, "/a.txt", { fetch, maxSize: 4 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(S3TransferError);
    expect((error as Error).message).toContain("over the 4 bytes maxSize allows");
  });

  it("holds a download of no announced length to maxSize as it comes with S3TransferError", async () => {
    const { client } = s3Server(presigned("/a.txt"));
    const body = webStream([new Uint8Array(3), new Uint8Array(3)]);
    const { fetch } = storage(new Response(body));
    await expect(
      downloadS3File(client, CID, "/a.txt", { fetch, maxSize: 4 }),
    ).rejects.toBeInstanceOf(S3TransferError);
  });

  it("refuses a negative maxSize or negative seekPosition before sending", async () => {
    const { client, sent } = s3Server();
    await expect(downloadS3File(client, CID, "/a", { maxSize: -1 })).rejects.toBeInstanceOf(
      RangeError,
    );
    await expect(downloadS3File(client, CID, "/a", { seekPosition: -1n })).rejects.toBeInstanceOf(
      RangeError,
    );
    expect(sent).toEqual([]);
  });
});
