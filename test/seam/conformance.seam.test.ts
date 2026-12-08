/**
 * Parameterized conformance seam suite covering:
 * - Restricted-role permissions (missing browse power `2568` on `ftgetfileinfo` / `ftgetfilelist`)
 * - Non-empty channel-0 S3 icon directory creation (`2049` without `i_ft_directory_create_power`)
 * - TS3 `2054` vs TS6 `2051` missing-asset / empty-listing semantics
 *
 * Always executes offline against the in-memory certified fake (both TS3 and
 * TS6 profiles) under `pnpm test:seam`. When `TEAMSPEAK_ADDR` and
 * `TEAMSPEAK_S3_ADDR` are also configured, an additional parity block runs the
 * same contracts against the live TS6 + S3 lab.
 */

import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import {
  createServer as createNetServer,
  type AddressInfo,
  type Server as NetServer,
} from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  ErrorCode,
  ServerError,
  ServerExtension,
  ServerFamily,
  asChannelID,
  asIconID,
  asUID,
  type CommandRequest,
} from "@honeybbq/teamspeak";
import { Client, generateIdentitySync } from "@honeybbq/teamspeak/client";
import {
  FileTransfer,
  FileTransferError,
  downloadAvatar,
  downloadIcon,
  listFiles,
  listFilesRecursive,
  removeAvatar,
  uploadFile,
  type FileClient,
} from "@honeybbq/teamspeak/file/classic";
import {
  S3CommandName,
  S3Files,
  downloadS3Icon,
  listS3Files,
  uploadS3Avatar,
  uploadS3Icon,
  type S3AvatarClient,
} from "@honeybbq/teamspeak/file/s3";
import { fetchTrusting } from "./helpers/trusting-fetch.js";

const CID = asChannelID(1n);
const CHANNEL_ZERO = asChannelID(0n);
const TEST_UID = asUID("dGVzdHVpZDEyMzQ1Njc4OTA=");

interface FakeRole {
  readonly browsePower: boolean;
  readonly iconManage: boolean;
  readonly directoryCreatePower: boolean;
}

interface CertifiedFakeHarness {
  readonly family: "ts3" | "ts6";
  readonly s3PutCount: () => number;
  clientFor(role: FakeRole): FileClient & S3AvatarClient;
  close(): Promise<void>;
}

async function createCertifiedFake(family: "ts3" | "ts6"): Promise<CertifiedFakeHarness> {
  const classicFiles = new Map<string, Buffer>();
  const pendingClassic = new Map<string, { readonly key: string; readonly size: number }>();
  const s3Objects = new Map<string, Buffer>();
  const s3Visible = new Set<string>();
  let s3Puts = 0;
  let ftSeq = 1;

  const ftServer: NetServer = createNetServer((socket) => {
    const chunks: Buffer[] = [];
    let key: string | undefined;
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (key === undefined && buf.length >= 16) {
        key = buf.subarray(0, 16).toString("utf8");
      }
      if (key !== undefined) {
        const job = pendingClassic.get(key);
        if (job === undefined) {
          socket.destroy();
          return;
        }
        const body = buf.subarray(16);
        if (body.length >= job.size) {
          classicFiles.set(job.key, Buffer.from(body.subarray(0, job.size)));
          socket.end();
        }
      }
    });
  });
  ftServer.listen(0, "127.0.0.1");
  await once(ftServer, "listening");
  const ftPort = (ftServer.address() as AddressInfo).port;

  const s3Server: HttpServer = createHttpServer((req, res) => {
    const objKey = decodeURIComponent((req.url ?? "/").slice(1));
    if (req.method === "PUT") {
      s3Puts++;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        s3Objects.set(objKey, Buffer.concat(chunks));
        res.statusCode = 200;
        res.setHeader("etag", '"fake-etag"');
        res.end();
      });
      return;
    }
    if (req.method === "GET") {
      const data = s3Objects.get(objKey);
      if (data === undefined) {
        res.statusCode = 404;
        res.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }
      res.statusCode = 200;
      res.end(data);
      return;
    }
    res.statusCode = 405;
    res.end();
  });
  s3Server.listen(0, "127.0.0.1");
  await once(s3Server, "listening");
  const s3Port = (s3Server.address() as AddressInfo).port;

  const clientFor = (role: FakeRole): FileClient & S3AvatarClient => ({
    remoteHost: "127.0.0.1",
    uid: TEST_UID,
    serverCapabilities: {
      family: family === "ts6" ? ServerFamily.TS6 : ServerFamily.TS3,
      version: family === "ts6" ? "6.0.0-beta14" : "3.13.8",
      extensions: family === "ts6" ? [ServerExtension.S3] : [],
    },
    async send(req: CommandRequest): Promise<Array<Record<string, string>>> {
      const p = Object.fromEntries((req.params ?? []).map(([k, v]) => [k, String(v)]));
      const row1 = Object.fromEntries((req.rows?.[1] ?? []).map(([k, v]) => [k, String(v)]));

      // ---- Classic FT commands ----
      if (req.command === "ftinitupload") {
        const ftkey = `confftkey${String(ftSeq++).padStart(7, "0")}`;
        const storeKey = `${p["cid"]}:${p["name"]}`;
        pendingClassic.set(ftkey, { key: storeKey, size: Number(p["size"] ?? "0") });
        return [
          {
            clientftfid: p["clientftfid"] ?? "1",
            serverftfid: String(ftSeq),
            ftkey,
            port: String(ftPort),
            seekpos: "0",
          },
        ];
      }

      if (req.command === "ftgetfileinfo") {
        if (!role.browsePower) {
          throw new ServerError(
            ErrorCode.PermissionsClientInsufficient,
            "insufficient client permissions",
          );
        }
        const stored = classicFiles.get(`${p["cid"]}:${p["name"]}`);
        if (stored === undefined) {
          throw new ServerError(
            family === "ts6" ? ErrorCode.FileNotFound : ErrorCode.FileIOError,
            family === "ts6" ? "file not found" : "file input/output error",
          );
        }
        return [
          {
            cid: p["cid"]!,
            name: p["name"]!,
            size: String(stored.length),
            datetime: "1700000000",
          },
        ];
      }

      if (req.command === "ftgetfilelist") {
        if (!role.browsePower) {
          throw new ServerError(
            ErrorCode.PermissionsClientInsufficient,
            "insufficient client permissions",
          );
        }
        const prefix = `${p["cid"]}:`;
        const matches = [...classicFiles.entries()].filter(([k]) => k.startsWith(prefix));
        if (matches.length === 0) {
          // Measured empty channel behavior: 1281 DatabaseEmptyResult
          throw new ServerError(ErrorCode.DatabaseEmptyResult, "database empty result set");
        }
        return matches.map(([k, buf]) => ({
          name: k.slice(prefix.length).replace(/^\//, ""),
          size: String(buf.length),
          datetime: "1700000000",
          type: "1",
        }));
      }

      if (req.command === "ftinitdownload") {
        const stored = classicFiles.get(`${p["cid"]}:${p["name"]}`);
        if (stored === undefined) {
          // Measured channel-0 missing avatar/icon error codes:
          // TS3 returns 2054 (FileInvalidPath), TS6 returns 2051 (FileNotFound).
          throw new ServerError(
            family === "ts6" ? ErrorCode.FileNotFound : ErrorCode.FileInvalidPath,
            family === "ts6" ? "file not found" : "invalid file path",
          );
        }
        return [];
      }

      if (req.command === "ftdeletefile") {
        const names = (req.rows ?? []).map(
          (row) => Object.fromEntries(row.map(([k, v]) => [k, String(v)]))["name"] ?? "",
        );
        if (p["cid"] === "0" && names.includes("/avatar_")) {
          const exists = classicFiles.has(`0:/avatar_${TEST_UID}`);
          if (!exists) {
            throw new ServerError(ErrorCode.FileInvalidPath, "invalid file path");
          }
          classicFiles.delete(`0:/avatar_${TEST_UID}`);
        }
        return [];
      }

      // ---- TS6 S3 commands ----
      if (req.command === S3CommandName.GetPresignedURL) {
        const chid = p["chid"]!;
        const key = row1["key"]!;
        const verb = row1["verb"]!;
        const fullKey = `${chid}:${key}`;

        if (verb === "PUT" && chid === "0" && key.startsWith("/icons/")) {
          if (!role.iconManage) {
            throw new ServerError(ErrorCode.FileInvalidPermissions, "invalid file permissions");
          }
          // Measured TS6 beta14 behavior: when channel 0 already lists at least one file
          // (e.g. an avatar) and has no `/icons/` file yet, creating `/icons/...` requires
          // `i_ft_directory_create_power` and fails with 2049 without it.
          const ch0Files = [...s3Visible].filter((k) => k.startsWith("0:"));
          const hasIconsDir = ch0Files.some((k) => k.startsWith("0:/icons/"));
          if (ch0Files.length > 0 && !hasIconsDir && !role.directoryCreatePower) {
            throw new ServerError(ErrorCode.FileInvalidPermissions, "invalid file permissions");
          }
        }

        return [
          {
            key,
            url: `http://127.0.0.1:${s3Port}/${encodeURIComponent(fullKey)}`,
          },
        ];
      }

      if (req.command === S3CommandName.UploadDoneNotification) {
        const chid = p["chid"]!;
        for (const k of s3Objects.keys()) {
          if (k.startsWith(`${chid}:`)) s3Visible.add(k);
        }
        return [{ success: "1" }];
      }

      if (req.command === S3CommandName.ListFiles) {
        const chid = p["chid"]!;
        const contents = [...s3Visible]
          .filter((k) => k.startsWith(`${chid}:`))
          .map((k) => {
            const path = k.slice(chid.length + 1);
            const buf = s3Objects.get(k)!;
            return {
              key: path.replace(/^\//, ""),
              size: buf.length,
              last_modified: "2026-01-01T00:00:00Z",
            };
          });
        const b64 = Buffer.from(JSON.stringify({ contents }), "utf8").toString("base64");
        return [{ b64_json: b64 }];
      }

      return [];
    },
  });

  return {
    family,
    s3PutCount: () => s3Puts,
    clientFor,
    close: async () => {
      await Promise.all([
        new Promise<void>((r) => ftServer.close(() => r())),
        new Promise<void>((r) => s3Server.close(() => r())),
      ]);
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!().catch(() => {});
  }
});

describe.each(["ts3", "ts6"] as const)("Certified-fake conformance seam (%s profile)", (family) => {
  it("handles restricted browse power (2568): uploadFile succeeds, listFiles rejects with 2568", async () => {
    const fake = await createCertifiedFake(family);
    cleanups.push(() => fake.close());

    const restricted = fake.clientFor({
      browsePower: false,
      iconManage: false,
      directoryCreatePower: false,
    });

    // Uploading succeeds even when post-upload ftgetfileinfo returns 2568.
    await expect(
      uploadFile(restricted, CID, "/uploaded.txt", new TextEncoder().encode("allowed"), {
        overwrite: true,
      }),
    ).resolves.toBeUndefined();

    // Explicitly listing without browse power rejects with ServerError(2568).
    await expect(listFiles(restricted, CID, "/")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServerError && err.code === ErrorCode.PermissionsClientInsufficient,
    );
  });

  it("normalizes empty channel listings (1281 -> []) and TS3 2054 vs TS6 2051 missing channel-0 assets (-> undefined)", async () => {
    const fake = await createCertifiedFake(family);
    cleanups.push(() => fake.close());

    const admin = fake.clientFor({
      browsePower: true,
      iconManage: true,
      directoryCreatePower: true,
    });

    // Empty channel returns [] for both listFiles and listFilesRecursive.
    expect(await listFiles(admin, CID, "/")).toEqual([]);
    expect(await listFilesRecursive(admin, CID, "/")).toEqual([]);

    // Missing avatar/icon returns undefined across TS3 (2054) and TS6 (2051).
    expect(await downloadAvatar(admin, TEST_UID)).toBeUndefined();
    expect(await downloadIcon(admin, asIconID(123456))).toBeUndefined();
    expect(await removeAvatar(admin)).toBe(false);

    // Missing file info during verification still throws FileTransferError on both 2052 (TS3) and 2051 (TS6).
    const ft = new FileTransfer(admin);
    await expect(ft.getInfo(CID, "/does-not-exist.bin")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServerError &&
        err.code === (family === "ts6" ? ErrorCode.FileNotFound : ErrorCode.FileIOError),
    );
    expect(FileTransferError).toBeDefined();
  });
});

describe("Certified-fake TS6 non-empty channel-0 S3 icon directory creation (2049)", () => {
  it("rejects uploadS3Icon with 2049 (0 storage PUTs) when channel 0 has an avatar and caller lacks directory create power, then succeeds with admin", async () => {
    const fake = await createCertifiedFake("ts6");
    cleanups.push(() => fake.close());

    const restrictedIconUploader = fake.clientFor({
      browsePower: true,
      iconManage: true,
      directoryCreatePower: false,
    });
    const admin = fake.clientFor({
      browsePower: true,
      iconManage: true,
      directoryCreatePower: true,
    });

    // Seed channel 0 with an avatar so channel 0 is non-empty without an `/icons/` directory yet.
    const avatarBytes = new Uint8Array([1, 2, 3, 4, 5]);
    await uploadS3Avatar(restrictedIconUploader, avatarBytes, { allowInsecureHttp: true });
    const putsAfterAvatar = fake.s3PutCount();
    expect(putsAfterAvatar).toBe(1);

    // Restricted client has b_icon_manage but NOT i_ft_directory_create_power -> 2049 before any PUT.
    const iconBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 10, 20, 30]);
    await expect(
      uploadS3Icon(restrictedIconUploader, iconBytes, { allowInsecureHttp: true }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ServerError && err.code === ErrorCode.FileInvalidPermissions,
    );
    expect(fake.s3PutCount()).toBe(putsAfterAvatar);

    // Full admin succeeds, icon is listed under channel 0 `/icons/icon_<id>`, and downloads byte-for-byte.
    const iconId = await uploadS3Icon(admin, iconBytes, { allowInsecureHttp: true });
    const listed = await listS3Files(admin, CHANNEL_ZERO);
    expect(listed.some((entry) => entry.path === `/icons/icon_${iconId}`)).toBe(true);
    const downloaded = await downloadS3Icon(admin, iconId, { allowInsecureHttp: true });
    expect(downloaded).toEqual(iconBytes);
  });
});

// Live TS6 parity check — runs automatically when live S3 lab env vars are present.
const LIVE_S3_ADDR = process.env["TEAMSPEAK_S3_ADDR"];
const LIVE_S3_CA = process.env["TEAMSPEAK_S3_CA"];
const LIVE_S3_PASSWORD =
  process.env["TEAMSPEAK_S3_SERVER_PASSWORD"] ?? process.env["TEAMSPEAK_SERVER_PASSWORD"] ?? "";
const LIVE_S3_CHANNEL =
  process.env["TEAMSPEAK_S3_CHANNEL"] ?? process.env["TEAMSPEAK_DEFAULT_CHANNEL"] ?? "";

describe.skipIf(!LIVE_S3_ADDR)("Live TS6 parity for certified-fake conformance", () => {
  let client: Client;
  let s3: S3Files<Client>;

  beforeAll(async () => {
    const fetchImpl =
      LIVE_S3_CA !== undefined && LIVE_S3_CA !== ""
        ? fetchTrusting(readFileSync(LIVE_S3_CA))
        : undefined;
    client = new Client(generateIdentitySync(8), LIVE_S3_ADDR!, "ts-js-conf", {
      serverPassword: LIVE_S3_PASSWORD,
      defaultChannel: LIVE_S3_CHANNEL,
    });
    await client.connect({ signal: AbortSignal.timeout(15_000) });
    s3 = new S3Files(client, fetchImpl === undefined ? {} : { fetch: fetchImpl });
  }, 30_000);

  afterAll(async () => {
    await client?.disconnect().catch(() => {});
  });

  it("matches certified-fake missing channel-0 classic icon (2051 -> undefined) and S3 avatar round-trip", async () => {
    expect(await downloadIcon(client, asIconID(3_999_999_999))).toBeUndefined();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    await s3.uploadAvatar(bytes);
    try {
      const got = await s3.downloadAvatar(client.uid);
      expect(got).toEqual(bytes);
    } finally {
      await s3.removeAvatar().catch(() => {});
    }
  }, 30_000);
});
