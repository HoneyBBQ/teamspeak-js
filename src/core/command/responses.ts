/**
 * Where each command's answer actually arrives.
 *
 * ServerQuery answers a query with nameless rows followed by `error`. The voice
 * protocol often does not: it answers `servergrouplist` with a named
 * `notifyservergrouplist` command, `clientgetuidfromclid` with
 * `notifyclientuidfromclid`, and so on. A client that only collects nameless
 * rows reports an empty success for every one of those — which this SDK did,
 * and documented as a property of the protocol.
 *
 * Most notifications carry no return_code, so nothing on the wire ties one to
 * the command that caused it; the two stream notifications that answer
 * `setupstream` and `requeststreaminfo` are the exceptions and echo it, and
 * `setupstream` is matched on that echo. The
 * pairing is a property of the command, and this table is where it lives. It was measured command by command
 * against TS3 3.13.8 and TS6 6.0.0-beta13.1, which answer identically — see
 * scripts/probe-response-shapes.mts to re-run that measurement.
 *
 * Commands not listed answer with nameless rows, or with nothing.
 */

import type { CommandRequest } from "./request.js";

/** How the voice protocol delivers one command's data. */
export interface ResponseSpec {
  /**
   * Notifications carrying the data, sent before the command's `error`.
   *
   * Rows of these are attributed to the command whose `error` follows them.
   * The same notification can also arrive unprompted — `notifyservergrouplist`
   * after someone else edits a group — so they are still dispatched as events.
   */
  readonly notifications?: readonly string[];
  /**
   * Keep only rows whose `invokerid` is the client itself.
   *
   * `notifychannelcreated` is broadcast for every channel anyone creates; the
   * one answering our `channelcreate` is the one we invoked.
   */
  readonly ownRowsOnly?: boolean;
  /**
   * The request parameter the answer echoes back, to tell the row that answers
   * from the same notification sent for someone else.
   *
   * `notifyclientupdated` goes out whenever any client changes, and
   * `notifychanneledited` whenever any channel does, so the row answering
   * `clientgetvariables clid=7` is the one with `clid=7`. A row that names
   * another value is no answer; one that does not carry the key is taken, as is
   * every row when the request did not carry it.
   */
  readonly echoKey?: string;
  /**
   * Notifications that answer a command wherever they fall against its
   * `error`, matched on a request field. A row that arrived before the `error`
   * counts; if none has, the command waits for one, until its timeout or
   * signal gives up.
   *
   * The key `return_code` is the number the client itself appended to the
   * command, for answers that echo it.
   *
   * File transfer negotiation reports its key once the command has already
   * succeeded, echoing the `clientftfid` the request carried; that echo is the
   * only link between the two.
   */
  readonly correlated?: {
    readonly notifications: readonly string[];
    /** Request parameter the answer echoes back. */
    readonly key: string;
    /**
     * A notification that reports failure rather than data. Its `status` is an
     * ordinary server error id: an `ftinitupload` refused for permissions
     * answers `error id=0` and then this with `status=2568`.
     */
    readonly failure?: string;
    /**
     * The answer ends the command: the server sends no `error` after it, so
     * the command settles on the answer. An `error` still settles it when the
     * server refuses the command, and then no answer comes.
     */
    readonly endsCommand?: boolean;
  };
}

const inline = (...notifications: string[]): ResponseSpec => ({ notifications });

/** An inline answer that is also sent unprompted, for any `key` the request names. */
const echoing = (notification: string, key: string): ResponseSpec => ({
  notifications: [notification],
  echoKey: key,
});

/**
 * A TeamSpeak 6 S3 file transfer command, answered by a notification that
 * echoes the command's own return_code. Measured on TeamSpeak 6
 * 6.0.0-beta13.1; TeamSpeak 3 has none of these commands.
 */
const s3 = (answer: string, endsCommand?: true): ResponseSpec => ({
  correlated: { notifications: [answer], key: "return_code", ...(endsCommand && { endsCommand }) },
});

const fileTransfer = (answer: string): ResponseSpec => ({
  correlated: {
    notifications: [answer, "notifystatusfiletransfer"],
    key: "clientftfid",
    failure: "notifystatusfiletransfer",
  },
});

/** The table behind {@link responseSpec}, by command name; exported for the tests that check it against the name tables. */
export const RESPONSES: Readonly<Record<string, ResponseSpec>> = {
  apikeyadd: inline("notifyapikeyadd"),
  apikeylist: inline("notifyapikeylist"),
  banfind: inline("notifybanfind"),
  banlist: inline("notifybanlist"),
  channelclientpermlist: inline("notifychannelclientpermlist"),
  channelcreate: { notifications: ["notifychannelcreated"], ownRowsOnly: true },
  channelgetdescription: echoing("notifychanneledited", "cid"),
  channelgroupadd: inline("notifychannelgrouplist"),
  channelgroupclientlist: inline("notifychannelgroupclientlist"),
  channelgroupcopy: inline("notifychannelgrouplist"),
  channelgrouplist: inline("notifychannelgrouplist"),
  channelgrouppermlist: inline("notifychannelgrouppermlist"),
  channelpermlist: inline("notifychannelpermlist"),
  clientdbfind: inline("notifyclientdbfind"),
  clientdblist: inline("notifyclientdblist"),
  clientgetdbidfromuid: inline("notifyclientdbidfromuid"),
  clientgetids: inline("notifyclientids"),
  clientgetnamefromdbid: inline("notifyclientnamefromdbid"),
  clientgetnamefromuid: inline("notifyclientnamefromuid"),
  clientgetuidfromclid: inline("notifyclientuidfromclid"),
  // Matched on the echoed `clid`, wherever the row falls against the `error`,
  // as `getconnectioninfo` is: measured with `clientgetvariables` while other
  // commands were in flight, 600 times per server, TeamSpeak 6 6.0.0-beta13.1
  // sent `error id=0` ahead of the `notifyclientupdated` row twice (it came
  // back with no row), TeamSpeak 3 3.13.8 never (0 of 600). The same
  // notification goes out whenever any client changes, so only the echo says
  // which row answers.
  clientgetvariables: {
    correlated: { notifications: ["notifyclientupdated"], key: "clid" },
  },
  clientsetserverquerylogin: inline("notifyclientserverqueryloginpassword"),
  clientpermlist: inline("notifyclientpermlist"),
  complainlist: inline("notifycomplainlist"),
  // Matched on the echoed `clid`, wherever the row falls against the `error`:
  // TeamSpeak 6 sent `error id=0` ahead of the `notifyconnectioninfo` row in
  // about 3% of the commands (6 of 240) when four were in flight at once, never
  // with one at a time (over 800 sequential commands, both servers); TeamSpeak
  // 3 never did. Rows for the same client also arrive unprompted, when the
  // target answers the server's `notifyconnectioninforequest`, so a row's
  // position says nothing about which command it answers; the echo does.
  getconnectioninfo: {
    correlated: { notifications: ["notifyconnectioninfo"], key: "clid" },
  },
  ftgetfileinfo: inline("notifyfileinfo"),
  ftgetfilelist: inline("notifyfilelist"),
  ftinitdownload: fileTransfer("notifystartdownload"),
  ftinitupload: fileTransfer("notifystartupload"),
  ftlist: inline("notifyfiletransferlist"),
  logview: inline("notifyserverlog"),
  messageget: inline("notifymessage"),
  messagelist: inline("notifymessagelist"),
  permfind: inline("notifypermfind"),
  permget: inline("notifypermget"),
  permissionlist: inline("notifypermissionlist"),
  permoverview: inline("notifypermoverview"),
  privilegekeyadd: inline("notifytokenadd"),
  // Each row of the answer is one presigned URL, sent ahead of the `error`.
  s3ft_getpresignedurl: s3("notify_presigned_urls"),
  // The answer carries `success`; no `error` follows it, but a refusal (2568
  // for a client without delete power) is an `error` and no answer.
  s3ft_deletefile: s3("notify_s3ft_delete", true),
  // One answer for the whole batch, with no `error` after it.
  s3ft_deletefiles: s3("notify_s3ft_delete", true),
  // The file list, as one base64 JSON field, sent ahead of the `error`.
  s3ft_list_files: s3("notify_s3ft_file_list"),
  // The answer carries `success`, and no `error` follows it; a refusal (2568
  // for a client without rename power) is an `error` and no answer.
  s3ft_renamefile: s3("notify_s3ft_rename", true),
  // One answer for the whole batch, whose `success` is the last rename's.
  s3ft_renamefiles: s3("notify_s3ft_rename", true),
  // The answer carries `success`, and no `error` follows it.
  s3ft_upload_done_notification: s3("notify_s3ft_upload_done", true),
  privilegekeylist: inline("notifytokenlist"),
  servergetvariables: inline("notifyserverupdated"),
  servergroupadd: inline("notifyservergrouplist"),
  servergroupclientlist: inline("notifyservergroupclientlist"),
  servergroupcopy: inline("notifyservergrouplist"),
  servergrouplist: inline("notifyservergrouplist"),
  servergrouppermlist: inline("notifyservergrouppermlist"),
  servergroupsbyclientid: inline("notifyservergroupsbyclientid"),
  serverrequestconnectioninfo: inline("notifyserverconnectioninfo"),
  servertemppasswordlist: inline("notifyservertemppasswordlist"),
  // Announced to every client in the channel, the stream's own copy included;
  // only the publisher's carries the `return_code`, and it arrives ahead of
  // the `error` (measured on TeamSpeak 6 6.0.0-beta13.1: 500 of 500), which
  // the match does not depend on. Streams with the same name cannot be told
  // apart any other way.
  setupstream: { correlated: { notifications: ["notifystreamstarted"], key: "return_code" } },
  tokenadd: inline("notifytokenadd"),
  tokenlist: inline("notifytokenlist"),
};

/** The response shape of a command, or undefined for plain rows. */
export function responseSpec(command: string): ResponseSpec | undefined {
  return Object.hasOwn(RESPONSES, command) ? RESPONSES[command] : undefined;
}

const VOICE_RESPONSE_SPEC: unique symbol = Symbol("teamspeak.voiceResponse");

type TaggedCommandRequest = CommandRequest & {
  readonly [VOICE_RESPONSE_SPEC]?: ResponseSpec | undefined;
};

/**
 * Attach a voice-protocol {@link ResponseSpec} to a {@link CommandRequest} for
 * commands owned outside `core` (such as S3 file transfer or streams).
 *
 * Returns a shallow copy carrying the spec on a non-enumerable private symbol,
 * so it never leaks to `Object.keys` or `JSON.stringify` and never mutates the
 * caller's object. `Client.send` captures it before running `commandMiddleware`
 * so shallow `{ ...request }` clones in user middleware cannot strip it.
 */
export function withVoiceResponse(request: CommandRequest, spec: ResponseSpec): CommandRequest {
  const tagged: CommandRequest = { ...request };
  Object.defineProperty(tagged, VOICE_RESPONSE_SPEC, { value: spec, enumerable: false });
  return tagged;
}

/** Read the voice-protocol {@link ResponseSpec} attached by {@link withVoiceResponse}, if any. */
export function getVoiceResponse(request: CommandRequest): ResponseSpec | undefined {
  return (request as TaggedCommandRequest)[VOICE_RESPONSE_SPEC];
}
