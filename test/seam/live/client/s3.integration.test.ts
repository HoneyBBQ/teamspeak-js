/**
 * Live tests of TeamSpeak 6 S3 file transfer. The S3 tests run when
 * TEAMSPEAK_S3_ADDR names a TeamSpeak 6 server with S3 file transfer on, as
 * scripts/s3-lab.sh starts one; the ones that say a server without it is
 * refused run against TEAMSPEAK_ADDR.
 *
 *   ./scripts/s3-lab.sh /tmp/s3-lab   # appends TEAMSPEAK_S3_* to the fixture's file
 *   source /tmp/ts3-fixture.env && pnpm vitest run --project integration test/seam/live/client/s3.integration.test.ts --reporter=verbose
 *
 * The storage's certificate is from the CA in TEAMSPEAK_S3_CA, which these
 * tests add to the process's trusted ones.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  CommandTimeoutError,
  GroupType,
  ServerError,
  addChannelPermission,
  addPrivilegeKey,
  asChannelID,
  createChannel,
  deleteChannel,
  iconIDOf,
  listServerGroups,
  permissionByName,
  ServerExtension,
} from "@honeybbq/teamspeak";
import type { ChannelID, NotificationEvent } from "@honeybbq/teamspeak";
import { deleteFile, listFiles, uploadFile } from "@honeybbq/teamspeak/file/classic";
import {
  S3TransferError,
  S3UnsupportedError,
  completeS3FileUpload,
  deleteS3File,
  downloadS3Avatar,
  downloadS3File,
  downloadS3Icon,
  initS3FileDownload,
  initS3FileUpload,
  listS3Files,
  removeS3Avatar,
  removeS3Icon,
  renameS3File,
  renameS3Files,
  s3AvatarPath,
  s3IconPath,
  uploadS3Avatar,
  uploadS3File,
  uploadS3FileData,
  uploadS3Icon,
} from "@honeybbq/teamspeak/file/s3";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";
import { Client } from "@honeybbq/teamspeak/client";
import { generateIdentitySync } from "@honeybbq/teamspeak/client";
import type { EventMap } from "@honeybbq/teamspeak/client";
import { shouldSkip } from "../../strict-skip.js";

const S3_ADDR = process.env["TEAMSPEAK_S3_ADDR"];
const ADDR = process.env["TEAMSPEAK_ADDR"];
const RUN = Date.now().toString(36).slice(-5);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Trust the S3 lab storage CA for this test file's process. */
function trustLab(): void {
  const caPath = process.env["TEAMSPEAK_S3_CA"];
  if (caPath !== undefined && caPath !== "") {
    tls.setDefaultCACertificates([
      ...tls.getCACertificates("default"),
      readFileSync(caPath, "utf8"),
    ]);
  }
}

async function connect(
  addr: string,
  serverPassword: string,
  nickname: string,
  privilegeKey = "",
): Promise<Client> {
  const client = new Client(generateIdentitySync(8), addr, nickname, {
    serverPassword,
    privilegeKey,
  });
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect({ signal: AbortSignal.timeout(10_000) });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      await sleep(2_000);
    }
  }
  await client.view.whenReady({ signal: AbortSignal.timeout(10_000) });
  return client;
}

const connectS3 = (nickname: string, privilegeKey = ""): Promise<Client> =>
  connect(
    S3_ADDR!,
    process.env["TEAMSPEAK_S3_SERVER_PASSWORD"] ?? "",
    `${nickname}-${RUN}`,
    privilegeKey,
  );

/** An administrator over a lab's WebQuery. */
async function labAdmin(prefix: string): Promise<QueryClient> {
  const query = new QueryClient({
    transport: webQuery({
      url: process.env[`${prefix}_QUERY_URL`] ?? "",
      apiKey: process.env[`${prefix}_QUERY_API_KEY`] ?? "",
    }),
    server: { id: 1 },
  });
  await query.connect();
  return query;
}

/** A key that puts the client using it in the Server Admin group. */
async function serverAdminKey(query: QueryClient): Promise<string> {
  const group = (await listServerGroups(query)).find(
    (g) => g.type === GroupType.Regular && /server admin/i.test(g.name),
  )!;
  return addPrivilegeKey(query, { serverGroupID: group.id, description: `s3-${RUN}` });
}

function nextEvent<K extends keyof EventMap>(
  client: Client,
  name: K,
  match: (payload: EventMap[K]) => boolean,
): Promise<EventMap[K]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`no ${name} event arrived`));
    }, 8_000);
    const off = (client.on as (n: K, l: (p: EventMap[K]) => void) => () => void)(name, (p) => {
      if (!match(p)) return;
      clearTimeout(timer);
      off();
      resolve(p);
    });
  });
}

const paths = async (client: Client, cid: ChannelID): Promise<string[]> =>
  (await listS3Files(client, cid)).map((entry) => entry.path);

describe.skipIf(shouldSkip(!S3_ADDR, "s3", "TEAMSPEAK_S3_ADDR is not set"))(
  "S3 file transfer — live",
  () => {
    let client: Client;
    let cid: ChannelID;
    const dir = `/ts-js-${RUN}`;

    beforeAll(async () => {
      trustLab();
      client = await connectS3("ts-js-s3");
      cid = client.channelID;
    });

    afterAll(async () => {
      await client?.disconnect();
    });

    it("is named among the server's extensions", () => {
      expect(client.serverCapabilities.extensions).toContain(ServerExtension.S3);
    });

    it("uploads, lists, downloads and deletes a file", async () => {
      const path = `${dir}/round-trip.bin`;
      const data = randomBytes(200_000);
      await uploadS3File(client, cid, path, data);

      const listed = (await listS3Files(client, cid)).find((entry) => entry.path === path);
      expect(listed?.size).toBe(200_000n);
      expect(listed?.modifiedAt).toBeInstanceOf(Date);

      expect(Buffer.from(await downloadS3File(client, cid, path)).equals(data)).toBe(true);

      await deleteS3File(client, cid, path);
      expect((await listS3Files(client, cid)).some((entry) => entry.path === path)).toBe(false);
      const error = await downloadS3File(client, cid, path).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(S3TransferError);
      expect((error as S3TransferError).status).toBe(404);
    });

    it("takes a stream of a declared size, and a Blob", async () => {
      const data = randomBytes(70_000);
      await uploadS3File(
        client,
        cid,
        `${dir}/stream.bin`,
        Readable.from([data.subarray(0, 1), data.subarray(1)]),
        {
          size: data.length,
        },
      );
      await uploadS3File(client, cid, `${dir}/blob.bin`, new Blob([data]));
      expect(Buffer.from(await downloadS3File(client, cid, `${dir}/stream.bin`)).equals(data)).toBe(
        true,
      );
      expect(Buffer.from(await downloadS3File(client, cid, `${dir}/blob.bin`)).equals(data)).toBe(
        true,
      );
      await deleteS3File(client, cid, `${dir}/stream.bin`);
      await deleteS3File(client, cid, `${dir}/blob.bin`);
    });

    it("downloads the rest of a file from seekPosition", async () => {
      const path = `${dir}/seek.bin`;
      const data = randomBytes(10_000);
      await uploadS3File(client, cid, path, data);
      const rest = await downloadS3File(client, cid, path, { seekPosition: 9_000n });
      expect(Buffer.from(rest).equals(data.subarray(9_000))).toBe(true);
      await deleteS3File(client, cid, path);
    });

    it("keeps names the server has to encode, and refuses server-disallowed path characters", async () => {
      const names = [
        `${dir}/a b+c#d&e=f%20g.txt`,
        `${dir}/ünï€ (1).txt`,
        `${dir}/nested/deeper/x.txt`,
      ];
      for (const path of names) await uploadS3File(client, cid, path, Buffer.from(path));
      const listed = new Set((await listS3Files(client, cid)).map((entry) => entry.path));
      for (const path of names) {
        expect(listed.has(path), path).toBe(true);
        expect(Buffer.from(await downloadS3File(client, cid, path)).toString()).toBe(path);
        await deleteS3File(client, cid, path);
      }
      // TeamSpeak 6 6.0.0-beta15 rejects Windows-reserved characters (?, *, :, \, <, >, ", |).
      for (const disallowed of [`${dir}/a?b.txt`, `${dir}/a:b.txt`]) {
        const error = await initS3FileUpload(client, cid, disallowed, 1n).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(2054);
      }
    });

    it("replaces a file already at the path", async () => {
      const path = `${dir}/replace.txt`;
      await uploadS3File(client, cid, path, Buffer.from("first"));
      await uploadS3File(client, cid, path, Buffer.from("second"));
      expect(Buffer.from(await downloadS3File(client, cid, path)).toString()).toBe("second");
      await deleteS3File(client, cid, path);
    });

    it("lists a stored file only once the server is told the upload is done", async () => {
      const path = `${dir}/uncompleted.txt`;
      const info = await initS3FileUpload(client, cid, path, 3n);
      await uploadS3FileData(info, Buffer.from("abc"));
      // A test that expects nothing measures once.
      await sleep(1_000);
      expect((await listS3Files(client, cid)).some((entry) => entry.path === path)).toBe(false);
      await completeS3FileUpload(client, info);
      expect((await listS3Files(client, cid)).some((entry) => entry.path === path)).toBe(true);
      await deleteS3File(client, cid, path);
    });

    it("signs a download of a file that is not there, which the storage answers with 404", async () => {
      const info = await initS3FileDownload(client, cid, `${dir}/never-uploaded.txt`);
      expect(info.url.startsWith("https://")).toBe(true);
      await expect(downloadS3File(client, cid, `${dir}/never-uploaded.txt`)).rejects.toMatchObject({
        status: 404,
      });
    });

    it("deletes a file that is not there without an error", async () => {
      await expect(deleteS3File(client, cid, `${dir}/never-uploaded.txt`)).resolves.toBeUndefined();
    });

    it("refuses to list or sign a download for a channel that does not exist", async () => {
      const missing = asChannelID(999_999);
      const listError = await listS3Files(client, missing).catch((e: unknown) => e);
      expect(listError).toBeInstanceOf(ServerError);
      expect((listError as ServerError).code).toBe(2568);
      await expect(initS3FileDownload(client, missing, "/a.txt")).rejects.toMatchObject({
        code: 2049,
      });
    });

    // The two commands that change files tell no other client about it.
    it("tells other clients nothing", async () => {
      const other = await connectS3("ts-js-s3-other");
      try {
        const seen: NotificationEvent[] = [];
        other.on("notification", (n) => seen.push(n));
        await sleep(500);
        seen.length = 0;
        const path = `${dir}/quiet.txt`;
        await uploadS3File(client, cid, path, Buffer.from("quiet"));
        await deleteS3File(client, cid, path);
        await sleep(1_000);
        // Pings and the like may come; nothing about files does.
        expect(seen.map((n) => n.name).filter((name) => /s3|file|presigned/i.test(name))).toEqual(
          [],
        );
      } finally {
        await other.disconnect();
      }
    });

    it("keeps its files apart from the classic file area", async () => {
      const s3Path = `${dir}/s3-only.txt`;
      await uploadS3File(client, cid, s3Path, Buffer.from("s3"));
      const classic = await listFiles(client, cid, "/").catch((e: unknown) => e);
      // An empty classic area is answered with "empty result set".
      const classicNames = Array.isArray(classic) ? classic.map((entry) => entry.name) : [];
      expect(classicNames).not.toContain(dir.slice(1));

      const classicName = `/ts-js-classic-${RUN}.txt`;
      await uploadFile(client, cid, classicName, Buffer.from("classic"));
      try {
        expect((await listS3Files(client, cid)).some((entry) => entry.path === classicName)).toBe(
          false,
        );
      } finally {
        await deleteFile(client, cid, classicName);
        await deleteS3File(client, cid, s3Path);
      }
    });

    it("deletes several files in one command", async () => {
      const files = [`${dir}/batch/a.txt`, `${dir}/batch/b.txt`, `${dir}/batch/c.txt`];
      for (const path of files) await uploadS3File(client, cid, path, Buffer.from(path));
      await deleteS3File(client, cid, files.slice(0, 2));
      const left = await paths(client, cid);
      expect(left).not.toContain(files[0]);
      expect(left).not.toContain(files[1]);
      expect(left).toContain(files[2]);
      await deleteS3File(client, cid, files[2]!);
    });

    // TeamSpeak 6 6.0.0-beta15 signs CopyObject properly, so renames run
    // directly against RustFS (which verifies every request's SigV4 signature).
    describe("renaming", () => {
      afterAll(async () => {
        for (const path of await paths(client, cid).catch(() => [])) {
          if (path.startsWith(`${dir}/rename/`))
            await deleteS3File(client, cid, path).catch(() => {});
        }
      });

      it("moves a file (including encoded names), which the list shows at once", async () => {
        const from = `${dir}/rename/ünï€ a+b.txt`;
        const to = `${dir}/rename/sub/ünï€ moved+b.txt`;
        await uploadS3File(client, cid, from, Buffer.from("content of a"));
        await renameS3File(client, cid, from, to);
        const listed = await paths(client, cid);
        expect(listed).toContain(to);
        expect(listed).not.toContain(from);
        expect(Buffer.from(await downloadS3File(client, cid, to)).toString()).toBe("content of a");
      });

      it("replaces a file at the new path", async () => {
        const from = `${dir}/rename/from.txt`;
        const to = `${dir}/rename/to.txt`;
        await uploadS3File(client, cid, from, Buffer.from("from"));
        await uploadS3File(client, cid, to, Buffer.from("to"));
        await renameS3File(client, cid, from, to);
        expect(Buffer.from(await downloadS3File(client, cid, to)).toString()).toBe("from");
        expect(await paths(client, cid)).not.toContain(from);
      });

      it("reports a rename of a missing file as S3TransferError and refuses renaming onto itself with 2054", async () => {
        await expect(
          renameS3File(client, cid, `${dir}/rename/missing.txt`, `${dir}/rename/x.txt`),
        ).rejects.toBeInstanceOf(S3TransferError);

        const self = `${dir}/rename/self.txt`;
        await uploadS3File(client, cid, self, Buffer.from("self"));
        const error = await renameS3File(client, cid, self, self).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(2054);
        expect(await paths(client, cid)).toContain(self);
      });

      // One answer for the batch, the last rename's.
      it("answers a batch for its last rename alone", async () => {
        await uploadS3File(client, cid, `${dir}/rename/b1.txt`, Buffer.from("b1"));
        await renameS3Files(client, cid, [
          { oldPath: `${dir}/rename/nothing.txt`, newPath: `${dir}/rename/n1.txt` },
          { oldPath: `${dir}/rename/b1.txt`, newPath: `${dir}/rename/batch/b1.txt` },
        ]);
        expect(await paths(client, cid)).toContain(`${dir}/rename/batch/b1.txt`);

        await uploadS3File(client, cid, `${dir}/rename/b2.txt`, Buffer.from("b2"));
        const error = await renameS3Files(client, cid, [
          { oldPath: `${dir}/rename/b2.txt`, newPath: `${dir}/rename/batch/b2.txt` },
          { oldPath: `${dir}/rename/nothing.txt`, newPath: `${dir}/rename/n2.txt` },
        ]).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(S3TransferError);
        // The earlier rename was done all the same; the list catches up a moment later.
        let listed: string[] = [];
        for (
          let attempt = 0;
          attempt < 20 && !listed.includes(`${dir}/rename/batch/b2.txt`);
          attempt++
        ) {
          await sleep(250);
          listed = await paths(client, cid);
        }
        expect(listed).toContain(`${dir}/rename/batch/b2.txt`);
      });
    });

    describe("avatars and icons", () => {
      let bystander: Client;
      let iconOwner: Client;
      let query: QueryClient;

      beforeAll(async () => {
        bystander = await connectS3("ts-js-s3-bystander");
        query = await labAdmin("TEAMSPEAK_S3");
        // Icons need b_icon_manage and i_max_icon_filesize, which a Server Admin has.
        iconOwner = await connectS3("ts-js-s3-icons", await serverAdminKey(query));
      });

      afterAll(async () => {
        await removeS3Avatar(client).catch(() => {});
        await bystander?.disconnect();
        await iconOwner?.disconnect();
        await query?.disconnect();
      });

      it("uploads an avatar that a bystander sees flagged and downloads byte for byte", async () => {
        const data = Buffer.from(`not really a picture ${RUN}`);
        const md5 = createHash("md5").update(data).digest("hex");
        const seen = nextEvent(
          bystander,
          "clientUpdated",
          (e) => e.clientID === client.clientID && e.changes.avatar === md5,
        );
        expect(await uploadS3Avatar(client, data)).toBe(md5);
        await seen;
        const got = await downloadS3Avatar(bystander, client.uid);
        expect(got && Buffer.from(got).equals(data)).toBe(true);
        // Kept in channel 0 under the uploader's avatar name, apart from the classic store.
        expect(await paths(iconOwner, asChannelID(0))).toContain(s3AvatarPath(client.uid));

        const cleared = nextEvent(
          bystander,
          "clientUpdated",
          (e) => e.clientID === client.clientID && "avatar" in e.changes && !e.changes.avatar,
        );
        await removeS3Avatar(client);
        await cleared;
        expect(await downloadS3Avatar(bystander, client.uid)).toBeUndefined();
      });

      it("refuses another client's avatar to delete", async () => {
        await uploadS3Avatar(client, Buffer.from("mine"));
        const error = await deleteS3File(bystander, asChannelID(0), s3AvatarPath(client.uid)).catch(
          (e: unknown) => e,
        );
        expect((error as ServerError).code).toBe(2568);
        await removeS3Avatar(client);
      });

      it("refuses an avatar over the size limit with 2049", async () => {
        await expect(uploadS3Avatar(client, Buffer.alloc(200_001, 1))).rejects.toMatchObject({
          code: 2049,
        });
      });

      it("uploads an icon under /icons/icon_<id> that a bystander downloads, and deletes it", async () => {
        const data = Buffer.from(`\x89PNG icon ${RUN}`);
        const id = await uploadS3Icon(iconOwner, data);
        expect(id).toBe(iconIDOf(data));
        const stored = await paths(iconOwner, asChannelID(0));
        expect(stored).toContain(s3IconPath(id));
        expect(stored).not.toContain(`/icon_${id}`);

        const got = await downloadS3Icon(bystander, id);
        expect(got && Buffer.from(got).equals(data)).toBe(true);
        await removeS3Icon(iconOwner, id);
        expect(await paths(iconOwner, asChannelID(0))).not.toContain(s3IconPath(id));
        expect(await downloadS3Icon(bystander, id)).toBeUndefined();
      });

      it("downloads and removes an icon stored at /icons/icon_<id> via the generic S3 API", async () => {
        const data = Buffer.from(`\x89PNG official client icon ${RUN}`);
        const id = iconIDOf(data);
        const path = `/icons/icon_${id}`;
        await uploadS3File(iconOwner, asChannelID(0), path, data);
        try {
          const got = await downloadS3Icon(bystander, id);
          expect(got && Buffer.from(got).equals(data)).toBe(true);

          await removeS3Icon(iconOwner, id);
          await expect(downloadS3File(bystander, asChannelID(0), path)).rejects.toMatchObject({
            status: 404,
          });
        } finally {
          await deleteS3File(iconOwner, asChannelID(0), path).catch(() => {});
        }
      });

      it("refuses an icon over the size limit with 2049", async () => {
        await expect(uploadS3Icon(iconOwner, Buffer.alloc(8193, 1))).rejects.toMatchObject({
          code: 2049,
        });
      });

      it("refuses icons to a client without b_icon_manage", async () => {
        const data = Buffer.from(`icon ${RUN}`);
        await expect(uploadS3Icon(bystander, data)).rejects.toMatchObject({ code: 2049 });
        await expect(removeS3Icon(bystander, iconIDOf(data))).rejects.toMatchObject({ code: 2568 });
      });
    });

    describe("permissions", () => {
      let query: QueryClient;
      let locked: ChannelID;
      let noDirectories: ChannelID;
      let noDelete: ChannelID;

      beforeAll(async () => {
        query = new QueryClient({
          transport: webQuery({
            url: process.env["TEAMSPEAK_S3_QUERY_URL"] ?? "",
            apiKey: process.env["TEAMSPEAK_S3_QUERY_API_KEY"] ?? "",
          }),
          server: { id: 1 },
        });
        await query.connect();
        locked = await createChannel(query, {
          name: `ts-js-s3-locked-${RUN}`,
          isPermanent: true,
        });
        // The fixture gives every client 100 of each file power.
        for (const power of ["upload", "download", "delete", "rename", "browse"]) {
          await addChannelPermission(
            query,
            locked,
            permissionByName(`i_ft_needed_file_${power}_power`),
            200,
          );
        }
        noDirectories = await createChannel(query, {
          name: `ts-js-s3-nodirs-${RUN}`,
          isPermanent: true,
        });
        await addChannelPermission(
          query,
          noDirectories,
          permissionByName("i_ft_needed_directory_create_power"),
          200,
        );
        noDelete = await createChannel(query, {
          name: `ts-js-s3-nodelete-${RUN}`,
          isPermanent: true,
        });
        await addChannelPermission(
          query,
          noDelete,
          permissionByName("i_ft_needed_file_delete_power"),
          200,
        );
      });

      afterAll(async () => {
        for (const channel of [locked, noDirectories, noDelete]) {
          if (channel !== undefined)
            await deleteChannel(query, channel, { force: true }).catch(() => {});
        }
        await query?.disconnect();
      });

      it("needs directory create power for a directory the list does not have", async () => {
        // Into an area with no files any path is taken.
        await uploadS3File(client, noDirectories, "/first/a.txt", Buffer.from("a"));
        try {
          await uploadS3File(client, noDirectories, "/first/b.txt", Buffer.from("b"));
          await uploadS3File(client, noDirectories, "/top.txt", Buffer.from("t"));
          const error = await initS3FileUpload(client, noDirectories, "/second/c.txt", 1n).catch(
            (e: unknown) => e,
          );
          expect(error).toBeInstanceOf(ServerError);
          expect((error as ServerError).code).toBe(2049);
        } finally {
          for (const path of ["/first/a.txt", "/first/b.txt", "/top.txt"]) {
            await deleteS3File(client, noDirectories, path);
          }
        }
      });

      it("refuses an upload without the power with 2049", async () => {
        const error = await initS3FileUpload(client, locked, "/a.txt", 1n).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(2049);
      });

      it("refuses a download without the power with 2049", async () => {
        const error = await initS3FileDownload(client, locked, "/a.txt").catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(2049);
      });

      it("refuses a delete without the power with 2568", async () => {
        const error = await deleteS3File(client, locked, "/a.txt").catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(2568);
        const batch = await deleteS3File(client, locked, ["/a.txt", "/b.txt"]).catch(
          (e: unknown) => e,
        );
        expect((batch as ServerError).code).toBe(2568);
      });

      it("refuses a rename without the power with 2568", async () => {
        const error = await renameS3File(client, locked, "/a.txt", "/b.txt").catch(
          (e: unknown) => e,
        );
        expect((error as ServerError).code).toBe(2568);
        const batch = await renameS3Files(client, locked, [
          { oldPath: "/a.txt", newPath: "/b.txt" },
        ]).catch((e: unknown) => e);
        expect((batch as ServerError).code).toBe(2568);
      });

      it("refuses a list without browse power with 2568", async () => {
        const error = await listS3Files(client, locked).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(2568);
        expect((error as ServerError).failedPermissionID).toBe(249);
      });

      it("needs delete power to replace an existing file on upload or rename", async () => {
        await uploadS3File(client, noDelete, "/existing.txt", Buffer.from("v1"));
        await uploadS3File(client, noDelete, "/source.txt", Buffer.from("src"));

        const uploadReplace = await initS3FileUpload(client, noDelete, "/existing.txt", 2n).catch(
          (e: unknown) => e,
        );
        expect(uploadReplace).toBeInstanceOf(ServerError);
        expect((uploadReplace as ServerError).code).toBe(2049);

        const renameReplace = await renameS3File(
          client,
          noDelete,
          "/source.txt",
          "/existing.txt",
        ).catch((e: unknown) => e);
        expect(renameReplace).toBeInstanceOf(ServerError);
        expect((renameReplace as ServerError).code).toBe(2568);
        expect((renameReplace as ServerError).failedPermissionID).toBe(245);

        // Renaming to a path that does not exist yet still succeeds without delete power.
        await renameS3File(client, noDelete, "/source.txt", "/fresh.txt");
        expect(await paths(client, noDelete)).toContain("/fresh.txt");
      });

      // ServerQuery has no presigned URLs to hand out.
      it("is not served over WebQuery", async () => {
        const error = await query
          .exec(`s3ft_list_files chid=${cid} chpw=`)
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(1538);
      });
    });
  },
);

describe.skipIf(shouldSkip(!ADDR, "env-missing", "TEAMSPEAK_ADDR is not set"))(
  "S3 file transfer on a server without it — live",
  () => {
    let client: Client;

    beforeAll(async () => {
      client = await connect(
        ADDR!,
        process.env["TEAMSPEAK_SERVER_PASSWORD"] ?? "",
        `ts-js-nos3-${RUN}`,
      );
    });

    afterAll(async () => {
      await client?.disconnect();
    });

    it("is refused before anything is sent", async () => {
      expect(client.serverCapabilities.extensions).not.toContain(ServerExtension.S3);
      const error = await listS3Files(client, client.channelID).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(S3UnsupportedError);
      expect((error as S3UnsupportedError).family).toBe(client.serverCapabilities.family);
    });

    // Why the functions refuse first: TeamSpeak 3 answers with an error that
    // names no command, so the command never ends; TeamSpeak 6 says 1035.
    it("would not be answered usefully", async () => {
      const error = await client
        .exec(`s3ft_list_files chid=${client.channelID} chpw=`, { timeoutMs: 3_000 })
        .catch((e: unknown) => e);
      if (client.serverCapabilities.family === "ts3") {
        expect(error).toBeInstanceOf(CommandTimeoutError);
      } else {
        expect(error).toBeInstanceOf(ServerError);
        expect((error as ServerError).code).toBe(1035);
      }
    });
  },
);
