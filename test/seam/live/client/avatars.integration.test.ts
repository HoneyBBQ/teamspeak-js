/**
 * Live tests of the avatar and icon helpers. Opt-in: they run when
 * TEAMSPEAK_ADDR is set. Uploading an icon needs b_icon_manage and setting one
 * needs the fixture's query endpoint, so those skip without it.
 *
 *   source /tmp/ts3-fixture.env && pnpm vitest run --project integration test/seam/live/client/avatars.integration.test.ts --reporter=verbose
 */

import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createChannel,
  deleteChannel,
  getChannelInfo,
  asChannelID,
  asIconID,
  avatarFileName,
  iconIDOf,
  setChannelIcon,
} from "@honeybbq/teamspeak";
import {
  deleteFile,
  downloadAvatar,
  downloadIcon,
  listFiles,
  removeAvatar,
  uploadAvatar,
  uploadIcon,
} from "@honeybbq/teamspeak/file/classic";
import type { QueryClient } from "@honeybbq/teamspeak/query";
import type { Client } from "@honeybbq/teamspeak/client";
import {
  HAS_ADMIN_QUERY,
  NO_VOICE,
  connectVoice,
  nextEvent,
  openAdminQuery,
} from "../../helpers/live.js";
import { shouldSkip } from "../../strict-skip.js";

const RUN = Date.now().toString(36).slice(-5);

describe.skipIf(
  shouldSkip(
    NO_VOICE || !HAS_ADMIN_QUERY,
    "env-missing",
    "TEAMSPEAK_ADDR or admin query is not set",
  ),
)("Avatars and icons — live", () => {
  let admin: QueryClient;
  let owner: Client; // a Server Admin, so it may manage icons
  let bystander: Client;

  beforeAll(async () => {
    admin = await openAdminQuery(`ts-js-av-admin-${RUN}`);
    owner = await connectVoice(`ts-js-ava-${RUN}`, { admin, groupName: /server admin/i });
    bystander = await connectVoice(`ts-js-avb-${RUN}`);
  }, 60_000);

  afterAll(async () => {
    await removeAvatar(owner).catch(() => {});
    await owner?.disconnect().catch(() => {});
    await bystander?.disconnect().catch(() => {});
    await admin?.disconnect().catch(() => {});
  });

  it("uploads an avatar that a bystander sees flagged and downloads byte for byte", async () => {
    const data = Buffer.from(`not really a picture ${RUN}`);
    const md5 = createHash("md5").update(data).digest("hex");
    const seen = nextEvent(
      bystander,
      "clientUpdated",
      (e) => e.clientID === owner.clientID && e.changes.avatar === md5,
    );
    expect(await uploadAvatar(owner, data)).toBe(md5);
    await seen;

    const stored = (await listFiles(owner, asChannelID(0n), "/")).map((f) => f.name);
    expect(stored).toContain(avatarFileName(owner.uid));

    const got = await downloadAvatar(bystander, owner.uid);
    expect(got && Buffer.from(got).equals(data)).toBe(true);

    expect(await removeAvatar(owner)).toBe(true);
    expect(await downloadAvatar(bystander, owner.uid)).toBeUndefined();
    expect(await removeAvatar(owner)).toBe(false);
  }, 40_000);

  it("refuses an avatar over the size limit without changing anything", async () => {
    await expect(uploadAvatar(owner, Buffer.alloc(200_001, 1))).rejects.toMatchObject({
      code: 2565,
    });
    expect(await downloadAvatar(bystander, owner.uid)).toBeUndefined();
  }, 20_000);

  it("uploads an icon, sets it on a channel and reads it back", async () => {
    const data = Buffer.from(`\x89PNG icon ${RUN}`);
    const id = await uploadIcon(owner, data);
    expect(id).toBe(iconIDOf(data));
    const cid = await createChannel(admin, { name: `ts-js-icon-${RUN}` });
    try {
      await setChannelIcon(admin, cid, id);
      expect((await getChannelInfo(admin, cid)).iconID).toBe(id);
      const got = await downloadIcon(bystander, id);
      expect(got && Buffer.from(got).equals(data)).toBe(true);
      await setChannelIcon(admin, cid, undefined);
      expect((await getChannelInfo(admin, cid)).iconID).toBeUndefined();
    } finally {
      await deleteChannel(admin, cid, { force: true }).catch(() => {});
      await deleteFile(owner, asChannelID(0n), `/icons/icon_${id}`).catch(() => {});
      await owner.exec(`ftdeletefile cid=0 cpw= name=\\/icon_${id}`).catch(() => {});
    }
  }, 40_000);

  // The server sends one icon id in three forms: unsigned in channelinfo,
  // signed in servergrouplist, and sign-extended to 64 bits in the voice
  // protocol's notifychanneledited. An id above 2^31 shows them apart.
  it("reads an icon above 2^31 the same through an edit, the welcome and a query", async () => {
    const id = asIconID(3009859579);
    const cid = await createChannel(admin, { name: `ts-js-iconf-${RUN}` });
    let late: Client | undefined;
    try {
      const edited = nextEvent(
        bystander,
        "channelEdited",
        (e) => e.channelID === cid && "iconID" in e.changes,
      );
      await setChannelIcon(admin, cid, id);
      expect((await edited).changes.iconID).toBe(id);
      expect(bystander.view.channel(cid)?.iconID).toBe(id);
      expect((await getChannelInfo(admin, cid)).iconID).toBe(id);
      late = await connectVoice(`ts-js-avl-${RUN}`);
      expect(late.view.channel(cid)?.iconID).toBe(id);
    } finally {
      await late?.disconnect().catch(() => {});
      await deleteChannel(admin, cid, { force: true }).catch(() => {});
    }
  }, 40_000);

  it("refuses an icon over the size limit", async () => {
    await expect(uploadIcon(owner, Buffer.alloc(8193, 1))).rejects.toMatchObject({ code: 2565 });
  }, 20_000);
});
