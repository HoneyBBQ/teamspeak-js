import { describe, expect, it } from "vitest";
import { CommandTracker, appendReturnCode } from "./commands.js";
import { getVoiceResponse, responseSpec, withVoiceResponse } from "../core/internal.js";
import type { ResponseSpec } from "../core/internal.js";
import type { CommandRequest } from "@honeybbq/teamspeak";
import { NotConnectedError, ServerError } from "@honeybbq/teamspeak";

/** A tracker past the welcome sequence, as it is once a session is up. */
function ready(ownClientID = 0): CommandTracker {
  const t = new CommandTracker(() => ownClientID);
  t.signalWelcomeComplete();
  return t;
}

describe("CommandTracker", () => {
  it("gives nameless rows to the command whose error follows them", async () => {
    const t = ready();
    const [rc, done] = t.register();
    t.buffer({ cid: "1" });
    t.buffer({ cid: "2" });
    t.resolve(rc, null);

    expect((await done).data).toEqual([{ cid: "1" }, { cid: "2" }]);
  });

  // The server answers in order, so the rows before error 1 are command 1's —
  // whatever order the two were registered in. The Go client used to hand
  // them to the newest pending command instead.
  it("keeps two in-flight answers apart", async () => {
    const t = ready();
    const [first, firstDone] = t.register();
    const [second, secondDone] = t.register();

    t.buffer({ cid: "1" });
    t.resolve(first, null);
    t.buffer({ clid: "7" });
    t.resolve(second, null);

    expect((await firstDone).data).toEqual([{ cid: "1" }]);
    expect((await secondDone).data).toEqual([{ clid: "7" }]);
  });

  it("takes a declared notification as the command's data", async () => {
    const t = ready();
    const [rc, done] = t.register(responseSpec("servergrouplist"));
    t.buffer({ sgid: "6", name: "Server Admin" }, "notifyservergrouplist");
    t.resolve(rc, null);

    expect((await done).data).toEqual([{ sgid: "6", name: "Server Admin" }]);
  });

  describe("clientgetvariables", () => {
    const spec = responseSpec("clientgetvariables");
    const row = (clid: string) => ({ clid, client_nickname: `c${clid}` });

    // `notifyclientupdated` is sent whenever any client changes, so a row for
    // someone else, or the client's own mute broadcast, can sit in front of
    // the row that answers.
    it("takes the row for the clid asked when it comes before the error", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "7");
      t.offerCorrelated("notifyclientupdated", row("3"));
      t.offerCorrelated("notifyclientupdated", row("7"));
      t.offerCorrelated("notifyclientupdated", row("9"));
      t.resolve(rc, null);
      expect((await done).data).toEqual([row("7")]);
    });

    // Recorded on TeamSpeak 6 with other commands in flight: the error first.
    it("takes the row for the clid asked when it comes after the error", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "7");
      let settled = false;
      void done.then(() => (settled = true));
      t.resolve(rc, null);
      await Promise.resolve();
      expect(settled).toBe(false);
      t.offerCorrelated("notifyclientupdated", row("3"));
      await Promise.resolve();
      expect(settled).toBe(false);
      t.offerCorrelated("notifyclientupdated", row("7"));
      expect((await done).data).toEqual([row("7")]);
    });

    it("never takes a row for another clid", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "7");
      t.offerCorrelated("notifyclientupdated", row("3"));
      t.resolve(rc, null);
      t.offerCorrelated("notifyclientupdated", row("9"));
      t.offerCorrelated("notifyclientupdated", row("7"));
      expect((await done).data).toEqual([row("7")]);
    });
  });

  describe("getconnectioninfo", () => {
    const spec = responseSpec("getconnectioninfo");
    const row = (clid: string) => ({ clid, connection_ping: "1" });

    // The recorded order on TeamSpeak 3, and on TeamSpeak 6 with one command
    // in flight: the row, then the error.
    it("takes the row that comes before the error", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "8");
      t.offerCorrelated("notifyconnectioninfo", row("8"));
      t.resolve(rc, null);
      expect((await done).data).toEqual([row("8")]);
    });

    // Recorded on TeamSpeak 6 with four in flight: the error first, the row
    // after. Position-based attribution answered NoData here.
    it("waits for the row when the error comes first", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "8");
      let settled = false;
      void done.then(() => (settled = true));
      t.resolve(rc, null);
      await Promise.resolve();
      expect(settled).toBe(false);
      t.offerCorrelated("notifyconnectioninfo", row("8"));
      expect((await done).data).toEqual([row("8")]);
    });

    it("ignores rows for other clients, wherever they fall", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "8");
      t.offerCorrelated("notifyconnectioninfo", row("3"));
      t.resolve(rc, null);
      t.offerCorrelated("notifyconnectioninfo", row("9"));
      t.offerCorrelated("notifyconnectioninfo", row("8"));
      expect((await done).data).toEqual([row("8")]);
    });

    // error 33, row 192, row 193, error 34, ... as recorded: each command gets
    // its own client's row, whatever the interleaving.
    it("keeps two in-flight commands for different clients apart", async () => {
      const t = ready();
      const [b, bDone] = t.register(spec, "192");
      const [c, cDone] = t.register(spec, "193");
      t.resolve(b, null);
      t.offerCorrelated("notifyconnectioninfo", row("192"));
      t.offerCorrelated("notifyconnectioninfo", row("193"));
      t.resolve(c, null);
      expect((await bDone).data).toEqual([row("192")]);
      expect((await cDone).data).toEqual([row("193")]);
    });

    it("fails on the error without waiting for a row", async () => {
      const t = ready();
      const [rc, done] = t.register(spec, "8");
      const err = new ServerError(512, "invalid clientID");
      t.resolve(rc, err);
      expect((await done).err).toBe(err);
    });
  });

  it("takes a row without the echoed key, and every row when the request had none", async () => {
    const t = ready();
    const [first, firstDone] = t.register(responseSpec("channelgetdescription"), undefined, "4");
    t.buffer({ channel_description: "no cid" }, "notifychanneledited");
    t.buffer({ cid: "5", channel_description: "other" }, "notifychanneledited");
    t.resolve(first, null);
    expect((await firstDone).data).toEqual([{ channel_description: "no cid" }]);

    const [second, secondDone] = t.register(responseSpec("channelgetdescription"));
    t.buffer({ cid: "3" }, "notifychanneledited");
    t.resolve(second, null);
    expect((await secondDone).data).toEqual([{ cid: "3" }]);
  });

  // An event that happens to arrive between a command and its answer is not
  // the answer.
  it("leaves undeclared notifications out", async () => {
    const t = ready();
    const [rc, done] = t.register(responseSpec("servergrouplist"));
    t.buffer({ clid: "3", ctid: "2" }, "notifyclientmoved");
    t.resolve(rc, null);

    expect((await done).data).toEqual([]);
  });

  it("keeps only the rows this client invoked when the spec says so", async () => {
    const t = ready(5);
    const [rc, done] = t.register(responseSpec("channelcreate"));
    t.buffer({ cid: "8", invokerid: "9" }, "notifychannelcreated");
    t.buffer({ cid: "9", invokerid: "5" }, "notifychannelcreated");
    t.resolve(rc, null);

    expect((await done).data).toEqual([{ cid: "9", invokerid: "5" }]);
  });

  it("drops rows sent before the welcome sequence ends", async () => {
    const t = new CommandTracker();
    const [rc, done] = t.register();
    t.buffer({ cid: "0" });
    t.resolve(rc, null);

    expect((await done).data).toEqual([]);
  });

  describe("answers that follow the error", () => {
    const upload = responseSpec("ftinitupload");

    it("waits for the answer the error promised", async () => {
      const t = ready();
      const [rc, done] = t.register(upload, "4");
      let settled = false;
      void done.then(() => (settled = true));

      t.resolve(rc, null);
      await Promise.resolve();
      expect(settled).toBe(false);

      t.offerCorrelated("notifystartupload", { clientftfid: "4", ftkey: "k", port: "30033" });
      expect((await done).data).toEqual([{ clientftfid: "4", ftkey: "k", port: "30033" }]);
    });

    it("accepts the answer when it beats the error", async () => {
      const t = ready();
      const [rc, done] = t.register(upload, "4");
      t.offerCorrelated("notifystartupload", { clientftfid: "4", ftkey: "k" });
      t.resolve(rc, null);

      expect((await done).data).toEqual([{ clientftfid: "4", ftkey: "k" }]);
    });

    it("ignores an answer for another transfer", async () => {
      const t = ready();
      const [rc, done] = t.register(upload, "4");
      t.resolve(rc, null);
      t.offerCorrelated("notifystartupload", { clientftfid: "5", ftkey: "other" });
      t.offerCorrelated("notifystartupload", { clientftfid: "4", ftkey: "mine" });

      expect((await done).data).toEqual([{ clientftfid: "4", ftkey: "mine" }]);
    });

    // A command with no entry in the table (whoami, clientlist, anything sent
    // through exec) has no spec. A notification another command in flight
    // declares must pass it by; the Go client once read through the missing
    // spec and panicked.
    it("offers a notification past a command without a spec", async () => {
      const t = ready();
      const [, bare] = t.register();
      const [, bareCorrelated] = t.register(undefined, "4");
      const [rc, done] = t.register(upload, "4");
      t.resolve(rc, null);
      let bareSettled = false;
      void Promise.race([bare, bareCorrelated]).then(() => (bareSettled = true));

      t.offerCorrelated("notifystartupload", { clientftfid: "4", ftkey: "mine" });

      expect((await done).data).toEqual([{ clientftfid: "4", ftkey: "mine" }]);
      await Promise.resolve();
      expect(bareSettled).toBe(false);
    });

    // The voice protocol answers a refused upload with `error id=0` and then a
    // status notification; reporting that as success with no key is how the
    // refusal used to vanish.
    it("turns a failure status into a server error", async () => {
      const t = ready();
      const [rc, done] = t.register(upload, "4");
      t.resolve(rc, null);
      t.offerCorrelated("notifystatusfiletransfer", {
        clientftfid: "4",
        status: "2568",
        msg: "insufficient client permissions",
      });

      const { err } = await done;
      expect(err).toBeInstanceOf(ServerError);
      expect((err as ServerError).code).toBe(2568);
    });

    // As the `error` line's refusals do, and as the Go SDK's does.
    it("keeps the failure's extra_msg", async () => {
      const t = ready();
      const [rc, done] = t.register(upload, "4");
      t.resolve(rc, null);
      t.offerCorrelated("notifystatusfiletransfer", {
        clientftfid: "4",
        status: "2054",
        msg: "file already exists",
        extra_msg: "/a.txt",
      });

      const { err } = await done;
      expect((err as ServerError).extraMessage).toBe("/a.txt");
    });
  });

  describe("answers matched on the return_code", () => {
    const setup: ResponseSpec = {
      correlated: { notifications: ["notifystreamstarted"], key: "return_code" },
    };
    const announce = (rc: number | undefined, id = "s"): Record<string, string> =>
      rc === undefined ? { id, clid: "7" } : { id, clid: "7", return_code: String(rc) };

    it("takes the announcement that beats the error", async () => {
      const t = ready();
      const [rc, done] = t.register(setup);
      t.offerCorrelated("notifystreamstarted", announce(rc));
      t.resolve(rc, null);

      expect((await done).data).toEqual([announce(rc)]);
    });

    it("waits for the announcement that follows the error", async () => {
      const t = ready();
      const [rc, done] = t.register(setup);
      let settled = false;
      void done.then(() => (settled = true));
      t.resolve(rc, null);
      await Promise.resolve();
      expect(settled).toBe(false);

      t.offerCorrelated("notifystreamstarted", announce(rc));
      expect((await done).data).toEqual([announce(rc)]);
    });

    // Same name, same everything: the number is all that tells them apart.
    it("gives each of two in-flight commands its own announcement, in either order", async () => {
      const t = ready();
      const [first, firstDone] = t.register(setup);
      const [second, secondDone] = t.register(setup);
      t.offerCorrelated("notifystreamstarted", announce(second, "b"));
      t.offerCorrelated("notifystreamstarted", announce(first, "a"));
      t.resolve(first, null);
      t.resolve(second, null);

      expect((await firstDone).data).toEqual([announce(first, "a")]);
      expect((await secondDone).data).toEqual([announce(second, "b")]);
    });

    it("ignores a copy without a return_code, and a number nobody sent", async () => {
      const t = ready();
      const [rc, done] = t.register(setup);
      t.resolve(rc, null);
      t.offerCorrelated("notifystreamstarted", announce(undefined, "foreign"));
      t.offerCorrelated("notifystreamstarted", announce(rc + 5, "stranger"));
      t.offerCorrelated("notifystreamstarted", announce(rc, "mine"));

      expect((await done).data).toEqual([announce(rc, "mine")]);
    });

    it("reports a refusal without waiting for an announcement", async () => {
      const t = ready();
      const [rc, done] = t.register(setup);
      const refusal = new ServerError(2568, "insufficient client permissions");
      t.resolve(rc, refusal);

      expect((await done).err).toBe(refusal);
    });

    // The count is kept past a reset, so a row still in flight from before it
    // cannot match a command registered after.
    it("never reuses a number after a reset", async () => {
      const t = ready();
      const [before] = t.register(setup);
      t.reset(new NotConnectedError());
      t.signalWelcomeComplete();
      const [after, done] = t.register(setup);

      expect(after).toBeGreaterThan(before);
      t.offerCorrelated("notifystreamstarted", announce(before, "stale"));
      t.resolve(after, null);
      let settled = false;
      void done.then(() => (settled = true));
      await Promise.resolve();
      expect(settled).toBe(false);
      t.offerCorrelated("notifystreamstarted", announce(after, "fresh"));
      expect((await done).data).toEqual([announce(after, "fresh")]);
    });
  });

  it("fails every in-flight command on reset", async () => {
    const t = ready();
    const [, first] = t.register();
    const [, second] = t.register();
    const cause = new NotConnectedError();
    t.reset(cause);

    expect((await first).err).toBe(cause);
    expect((await second).err).toBe(cause);
  });

  // The TeamSpeak 6 S3 file transfer answers echo the command's own number.
  // Measured on 6.0.0-beta13.1: a presign answer comes ahead of the `error`;
  // an upload-done or delete answer is the last line, no `error` after it.
  describe("S3 file transfer answers", () => {
    const presignSpec: ResponseSpec = {
      correlated: { notifications: ["notify_presigned_urls"], key: "return_code" },
    };
    const uploadDoneSpec: ResponseSpec = {
      correlated: {
        notifications: ["notify_s3ft_upload_done"],
        key: "return_code",
        endsCommand: true,
      },
    };
    const deleteSpec: ResponseSpec = {
      correlated: {
        notifications: ["notify_s3ft_delete"],
        key: "return_code",
        endsCommand: true,
      },
    };

    it("takes a presign answer that comes ahead of the error", async () => {
      const t = ready();
      const [rc, done] = t.register(presignSpec);
      t.offerCorrelated("notify_presigned_urls", { return_code: String(rc), url: "u", key: "/k" });
      t.resolve(rc, null);

      expect((await done).data).toEqual([{ return_code: String(rc), url: "u", key: "/k" }]);
    });

    it("settles on an answer that ends the command", async () => {
      const t = ready();
      const [rc, done] = t.register(uploadDoneSpec);
      t.offerCorrelated("notify_s3ft_upload_done", { success: "1", return_code: String(rc) });

      const { err, data } = await done;
      expect(err).toBeNull();
      expect(data).toEqual([{ success: "1", return_code: String(rc) }]);
    });

    it("settles a refused delete on its error", async () => {
      const t = ready();
      const [rc, done] = t.register(deleteSpec);
      t.resolve(rc, new ServerError(2568, "insufficient client permissions"));

      expect((await done).err).toBeInstanceOf(ServerError);
    });

    // Two deletes in flight: each answer names its own command.
    it("gives each answer to the command whose number it echoes", async () => {
      const t = ready();
      const [first, firstDone] = t.register(deleteSpec);
      const [second, secondDone] = t.register(deleteSpec);
      t.offerCorrelated("notify_s3ft_delete", { success: "0", return_code: String(second) });
      t.offerCorrelated("notify_s3ft_delete", { success: "1", return_code: String(first) });

      expect((await firstDone).data).toEqual([{ success: "1", return_code: String(first) }]);
      expect((await secondDone).data).toEqual([{ success: "0", return_code: String(second) }]);
    });

    it("ignores an answer that echoes no pending command", async () => {
      const t = ready();
      const [rc, done] = t.register(uploadDoneSpec);
      let settled = false;
      void done.then(() => (settled = true));
      t.offerCorrelated("notify_s3ft_upload_done", { success: "1", return_code: String(rc + 1) });
      await Promise.resolve();
      expect(settled).toBe(false);
      t.unregister(rc);
    });
  });
});

describe("appendReturnCode", () => {
  it("appends the tracker's code", () => {
    expect(appendReturnCode("clientlist", 3)).toBe("clientlist return_code=3");
  });

  // A message body is escaped into one parameter, so text that merely contains
  // "return_code=" is not a return_code. It used to suppress the real one.
  it("is not fooled by a value containing the text", () => {
    expect(appendReturnCode("sendtextmessage targetmode=3 msg=see\\sreturn_code=9", 3)).toBe(
      "sendtextmessage targetmode=3 msg=see\\sreturn_code=9 return_code=3",
    );
  });

  it("refuses a command that brings its own", () => {
    expect(() => appendReturnCode("clientlist return_code=9", 3)).toThrow(TypeError);
  });
});

describe("withVoiceResponse", () => {
  it("attaches a ResponseSpec without leaking to Object.keys, JSON, or mutating the input", () => {
    const spec: ResponseSpec = {
      correlated: { notifications: ["notify_custom_reply"], key: "return_code", endsCommand: true },
    };
    const original: CommandRequest = Object.freeze<CommandRequest>({
      command: "custom_probe",
      params: [["key", "value"]],
    });

    const tagged = withVoiceResponse(original, spec);
    expect(tagged).not.toBe(original);
    expect(tagged).toEqual(original);
    expect(getVoiceResponse(tagged)).toBe(spec);
    expect(getVoiceResponse(original)).toBeUndefined();
    expect(Object.keys(tagged)).toEqual(["command", "params"]);
    expect(JSON.stringify(tagged)).toBe(JSON.stringify(original));
    // Shallow cloning strips the non-enumerable symbol — Client.send must
    // capture it before commandMiddleware runs.
    expect(getVoiceResponse({ ...tagged })).toBeUndefined();
  });
});
