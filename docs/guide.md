# Guide

How to connect, read the live server view, handle events, send voice and commands, transfer files (classic TCP and TeamSpeak 6 S3), and manage identities. The [configuration](configuration.md) page covers options and defaults, [streams](streams.md) covers TeamSpeak 6 screen share, and [serverquery](serverquery.md) covers the administration client.

## Client Lifecycle

| Member                                        | Description                                                                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `new Client(identity, addr, nickname, opts?)` | Create a new voice client (`@honeybbq/teamspeak/client`)                                                              |
| `connect({ signal? })`                        | Connect; resolves once the handshake completes                                                                        |
| `disconnect({ signal?, reasonMessage? })`     | Leave the server and close the connection                                                                             |
| `status`                                      | `"disconnected"`, `"connecting"` or `"connected"`                                                                     |
| `address`                                     | The address string as passed to the constructor (hostname, `host:port`, bracketed IPv6, or nickname)                  |
| `remoteHost`                                  | The resolved bare peer host of the connected server (without port or IPv6 brackets), or `undefined` when disconnected |
| `clientID`                                    | Our clid, assigned by the server                                                                                      |
| `channelID`                                   | The channel we are in                                                                                                 |
| `serverCapabilities`                          | Server version, family, uid hash algorithm and extensions                                                             |
| `uid`                                         | Our own uid, hashed as the server does                                                                                |
| `view`                                        | Live `ServerView` of channels, clients, groups and `view.server` (`ViewServer`)                                       |
| `roundTrip`                                   | Keepalive round trip, once a pong has come back                                                                       |

`address` preserves whatever string you passed to `new Client(...)` (for instance a SRV/TSDNS alias or a TeamSpeak server nickname). Once connected, `remoteHost` reports the bare host `connect()` actually dialed after resolution — with ports and IPv6 brackets stripped (`"127.0.0.1"`, `"::1"`, `"node4.hoster.net"`) — so classic file transfers in `@honeybbq/teamspeak/file/classic` reach the right host automatically.

`roundTrip` is the keepalive ping/pong round trip of the voice connection, the mean and standard deviation over the last 10 pongs; the first comes about 5 seconds after connecting, and a reconnect starts over. It is the ping this client reports when the server asks, and other clients see it as it was then, not as it is now.

`connect()` rejects with an `InvalidAddressError` for an address that cannot be one — no host, or a port outside 1–65535 — before anything starts; a host name that does not resolve fails with a `TeamspeakError` whose `cause` is the lookup's error. A `connect()` called while `disconnect()` is still saying goodbye waits for it to finish, then connects.

Commands, raw `exec`/`execNoWait`, voice and whispers need a connected client: until `connect()` resolves, and from the moment `disconnect()` begins, they fail with a `NotConnectedError` and send nothing.

## Server View and Channel Tree

`client.view` (`ServerView`, 1.0 Stable) tracks the server's channels, visible clients, server/channel groups, and mutable virtual-server settings from `initserver` and live notifications:

```typescript
await client.connect({ signal: AbortSignal.timeout(15_000) });
await client.view.whenReady({ signal: AbortSignal.timeout(10_000) });

// Typed virtual-server metadata (ViewServer) + raw wire escape hatch
const { server } = client.view;
console.log(server.name, server.iconID, server.bannerImageURL, server.maxClients);
console.log(server.raw["virtualserver_welcomemessage"]);

// Ordered channel tree navigation and roster lookups
for (const root of client.view.children()) {
  console.log(root.name, "clients:", client.view.clientsIn(root.id).length);
}
const myPath = client.view.path(client.channelID);
```

`client.view.server` is a typed `ViewServer` object: common mutable fields (`name`, `phoneticName`, `iconID`, `bannerURL`, `bannerImageURL`, `bannerMode`, `bannerIntervalMs`, `welcomeMessage`, `maxClients`, `reservedSlots`, `codecEncryptionMode`, `hostMessage`, `hostMessageMode`, `hostButtonURL`, `hostButtonImageURL`, `hostButtonTooltip`, `defaultServerGroup`, `defaultChannelGroup`, `defaultChannelAdminGroup`) are parsed for you, while `client.view.server.raw` preserves every `virtualserver_*` wire field observed (including unknown or future server properties). Calling `getServerVariables(client)` (from `@honeybbq/teamspeak/client`) fetches the full set of virtual-server variables and merges them into `client.view.server`.

To build a standalone ordered channel tree outside a `Client` (for example from a `QueryClient` call to `listChannels`), use `ChannelTree` from `@honeybbq/teamspeak` (1.0 Stable):

```typescript
import { ChannelTree, listChannels } from "@honeybbq/teamspeak";

const tree = new ChannelTree(await listChannels(client));
for (const channel of tree.children()) {
  console.log(channel.name, "children:", tree.children(channel.id).length);
}
```

## Events

Name an event with an `EventName` constant, or with its string: the two are the same, and the listener's payload type follows either.

```typescript
import { EventName } from "@honeybbq/teamspeak/client";

client.on(EventName.TextMessage, (message) => console.log(message.message));
client.on("textMessage", (message) => console.log(message.message)); // the same
```

| Method                                     | Description                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `on("connected", handler)`                 | Fires when fully connected (`ConnectedEvent`)                               |
| `on("disconnected", handler)`              | Fires on disconnect (`DisconnectedEvent`)                                   |
| `on("viewReady", handler)`                 | Fires when the initial welcome snapshot finishes loading (`ViewReadyEvent`) |
| `on("viewChanged", handler)`               | Fires whenever `client.view` changes (`ViewChangedEvent`)                   |
| `on("textMessage", handler)`               | Fires on text messages                                                      |
| `on("clientEnter", handler)`               | Fires when a client joins                                                   |
| `on("clientLeave", handler)`               | Fires when a client leaves (includes `previous` snapshot when known)        |
| `on("clientMoved", handler)`               | Fires when a client moves channels                                          |
| `on("clientUpdated", handler)`             | Fires when a client's properties change (`ClientUpdatedEvent`)              |
| `on("clientServerGroupAdded", handler)`    | Fires when a client joins a server group                                    |
| `on("clientServerGroupRemoved", handler)`  | Fires when a client leaves a server group                                   |
| `on("clientChannelGroupChanged", handler)` | Fires when a client's channel group changes                                 |
| `on("channelCreated", handler)`            | Fires when a channel is created                                             |
| `on("channelEdited", handler)`             | Fires when a channel's properties are edited                                |
| `on("channelMoved", handler)`              | Fires when a channel is moved or reordered                                  |
| `on("channelDeleted", handler)`            | Fires when a channel is deleted (includes `previous` snapshot when known)   |
| `on("channelDescriptionChanged", handler)` | Fires when a channel's description changes                                  |
| `on("channelPasswordChanged", handler)`    | Fires when a channel's password changes                                     |
| `on("serverEdited", handler)`              | Fires when the server's settings are edited                                 |
| `on("channelSubscribed", handler)`         | Fires when the bot is subscribed to a channel                               |
| `on("channelUnsubscribed", handler)`       | Fires when the bot is unsubscribed from a channel                           |
| `on("pluginCommand", handler)`             | Fires on a plugin command (`sendPluginCommand`)                             |
| `on("clientChatComposing", handler)`       | Fires when a client is typing a private message                             |
| `on("clientChatClosed", handler)`          | Fires when a client closes its private chat with the bot                    |
| `on("kicked", handler)`                    | Fires when the bot is kicked                                                |
| `on("poked", handler)`                     | Fires when poked by a client                                                |
| `on("voiceData", handler)`                 | Fires on incoming voice data                                                |

`on()` and `once()` return a function that removes the listener, which is also a `Disposable` (`using listener = client.on(...)`). Listeners run one at a time, in the order their events arrived, so a listener may call the client and await an answer. `disconnected` delivers a `DisconnectedEvent`: its `error` is `undefined` after `disconnect()` and the cause otherwise — a `ConnectionTimeoutError`, or a `RemovedError` for a kick, a ban (carrying `banDurationMs`, with `0` for a permanent ban, as on `KickedEvent` and `ClientLeaveEvent`) or a server stopping — and its `willReconnect` says whether the reconnect loop will try again. `connected` delivers a `ConnectedEvent`, whose `reconnected` is true for a session the reconnect loop made. `await using client = new Client(...)` disconnects when the scope ends.

`connected` is delivered after `connect()` resolves, so a listener added right after `await client.connect()` still hears it. `disconnect()` waits a second at most for the server to acknowledge its goodbye, less if its `signal` aborts sooner, and resolves once `disconnected` has been delivered. A `connect()` waits for an earlier session's `disconnected` to be delivered before it starts, so no listener or `events()` iterator of the new session hears the old one end.

A listener that throws does not stop the others: the event still reaches the listeners after it, and the exception surfaces as an `uncaughtException`, as an EventEmitter listener's would.

Voice is the exception to "every event in order": while more than 256 deliveries are waiting, voice frames are dropped (and counted in a warning at most every ten seconds) rather than queued without bound. See [Receiving voice](#receiving-voice).

`events(name, { signal })` is the same as an async iterator, buffering events that arrive while the loop body runs. The buffer is unbounded (voice excepted, see [Receiving voice](#receiving-voice)), so stop iterating when you stop reading. Aborting `signal` stops listening and makes the pending and later `next()` calls reject with the signal's reason, as Node's `events.on` does; `break`ing out of the loop, or a disconnect, ends it normally:

```typescript
for await (const msg of client.events("textMessage", { signal })) {
  await reply(msg);
}
```

`notification` is the catch-all: it delivers every notification the server sends, as it arrived, the ones that also have a typed event among them, after that event. It is how to reach one the SDK does not model; `NotificationName` (in `@honeybbq/teamspeak`) names the stable core notifications, while `S3NotificationName` (`@honeybbq/teamspeak/file/s3`) and `StreamNotificationName` (`@honeybbq/teamspeak/stream`) name their respective experimental notifications:

```typescript
import { NotificationName } from "@honeybbq/teamspeak";

client.on("notification", (n) => {
  if (n.name === NotificationName.ChannelEdited) console.log(n.params);
});
```

## Receiving voice

Take voice with the `events("voiceData")` iterator: it has a buffer of its own, so a slow consumer costs only its own frames, and each consumer reads at its own pace.

```typescript
for await (const v of client.events("voiceData", { signal })) {
  if (v.data.length === 0) {
    endSpeech(v.session, v.clientID, v.whisper); // the speaker stopped
    continue;
  }
  jitterBuffer(v.session, v.clientID, v.whisper).push(v.seq, v.codec, v.data, v.receivedAt);
}
```

A `VoiceDataEvent` has:

- `session`: `client.session` when the packet arrived. It starts at 1 and goes up with every connect and reconnect. A client id names a client only within one session, so when `session` changes, start every per-speaker state over.
- `clientID`: who is speaking.
- `whisper`: the packet type was VoiceWhisper. A speaker's whispers and its other voice count `seq` separately, and `whisper` is all a receiver learns about a whisper, not who it was for.
- `seq`: the speaker's own packet counter, which the server relays unchanged. It goes up by one for each packet the speaker sends, wraps from 65535 to 0, and is chosen by the speaker, so bound any wait or buffer it drives. Compare two with `((a - b) << 16 >> 16)`, a signed 16-bit difference, never `a < b`. The network and the server can reorder packets, and they are delivered as they arrived: put them in order yourself.
- `receivedAt`: when the datagram was read from the socket, in `performance.now()` milliseconds, a monotonic clock. It is the arrival time for de-jittering; the packet carries no time of its own.
- `codec` and `data`: one encoded frame, copied. The codec can change from one packet to the next. An empty `data` is the end of that speaker's speech by convention; the packet can be lost like any other, so do not rely on it alone.

Reorder by (`session`, `clientID`, `whisper`) and then by `seq`. A client that connects again gets another client id and counts `seq` from 0.

The iterator buffers at most 256 frames. When it is full, each new frame drops the **oldest** buffered one, since live audio is worth most when it is newest, and `iterator.dropped` counts the frames it has dropped. A listener added with `on("voiceData")` that falls behind loses frames before they are built, once more than 256 deliveries are waiting; that is logged as a warning at most every ten seconds, with the number dropped since the last one.

## Sending voice

The SDK sends encoded audio frames. It does not encode or decode audio and has no native addon: bring an Opus encoder and give `sendVoice` one encoded frame per call. Each call is one packet, and it goes out at once. The SDK does no pacing, so the caller sends frames in real time, one for each frame duration of the encoder it chose (see [flood control](flood-control.md) for what else the SDK leaves to you).

```typescript
import { Codec } from "@honeybbq/teamspeak";

// `encoder` is yours: it turns one frame of PCM into one Opus frame.
for await (const pcm of microphone) {
  client.sendVoice(encoder.encode(pcm), Codec.OpusVoice);
}
client.sendVoice(new Uint8Array(0), Codec.OpusVoice); // the end of speech
```

- `codec`: `Codec.OpusVoice` (mono, tuned for speech) or `Codec.OpusMusic` (stereo, tuned for music). The other values of `Codec` are Speex and CELT, which current clients no longer play. The SDK writes the codec byte as given and does not check it.
- An empty frame marks the end of speech. The server relays it, and listeners get a `voiceData` event with empty `data`. Send one when the speaker stops.
- `sendVoice(data, codec, options?)`, `sendWhisper(data, targets, codec, options?)` and `sendGroupWhisper(data, target, codec, options?)` take a `VoiceOptions`, which has no fields yet.
- `sendVoice` throws a `RangeError` for a frame over `MAX_VOICE_FRAME_SIZE` (484 bytes), before taking a voice packet id, and sends nothing.
- `sendVoice`, `sendWhisper` and `sendGroupWhisper` throw a `NotConnectedError` unless the client is connected, and send nothing.

A voice packet is at most 500 bytes — an 8-byte tag, a 5-byte header and a 3-byte voice header leave 484 bytes for the frame — and voice packets are never fragmented; the server drops a larger one without an error. Frame size averages about `bitrate × duration ÷ 8` (roughly 320 bytes at 128 kbit/s and 20 ms), and VBR spends more bytes on complex passages, peaking past 484 bytes on dense music. Stay under `MAX_VOICE_FRAME_SIZE` with CBR (or a peak at or below ~193 kbit/s at 20 ms), 10 ms frames, or libopus's `opus_encode(..., max_data_bytes = 484)`, which makes the encoder fit each frame itself. Whispers (`sendWhisper`, `sendGroupWhisper`) are not cut off this way.

### Whispers

A whisper goes to the targets you name instead of to the channel.

```typescript
import { GroupWhisperScope, GroupWhisperType } from "@honeybbq/teamspeak/client";

client.sendWhisper(frame, { clients: [clid], channels: [cid] }, Codec.OpusVoice);

client.sendGroupWhisper(
  frame,
  { type: GroupWhisperType.ServerGroup, scope: GroupWhisperScope.AllChannels, group: sgid },
  Codec.OpusVoice,
);
```

- `sendWhisper` takes `{ clients?, channels? }`. It throws a `RangeError` for no target at all, more than 32 clients, more than 255 channels, or an id the packet cannot hold.
- `sendGroupWhisper` takes a `type` (`GroupWhisperType`: a server group, a channel group, the channel commanders or all clients), a `scope` (`GroupWhisperScope`: which channels it reaches) and, for the two group types, the `group` id. It throws a `RangeError` for a type, scope or group id the packet cannot hold. The doc comments of `GroupWhisperType` and `GroupWhisperScope` say which values were tried on a live server and which carry the packet's names only.
- Whether a target hears a whisper is the server's decision, from the sender's `i_client_whisper_power` against the target's `i_client_needed_whisper_power`. Talk power does not apply to a whisper.
- The receiver learns only that a packet was a whisper (`whisper` on the `voiceData` event), not who it was for.

The rest of the rules that decide whether voice is relayed are below.

## What the server relays

The server decides whose voice reaches whom, and drops the rest without an error. Measured on TeamSpeak 3 3.13.8 and TeamSpeak 6 6.0.0-beta13.1:

- A speaker's voice to its channel is relayed while it may talk there: its `isTalker` is set, or its talk power is at least the channel's needed talk power. Being a priority speaker does not change that. A whisper does not need talk power.
- Neither is relayed while the speaker is away, input-muted, or without input hardware, as it last told the server with `updateClient`. A bot that sets `isAway` is not heard.
- A listener gets neither while it is output-muted or without output hardware. Being away or input-muted does not stop it hearing.
- Voice reaches only the clients in the channel. Subscribing to another channel shows its clients, not its voice.

## Commands

Every command implemented by both the voice protocol and ServerQuery is a typed function exported from `@honeybbq/teamspeak`. Protocol-exclusive commands live in their own entry points:

- **`@honeybbq/teamspeak/client`**: voice-only commands (`setQueryLogin`, `getServerVariables`, `getChannelDescription`, `subscribeChannel`, `subscribeAllChannels`, `unsubscribeChannel`, `unsubscribeAllChannels`, `muteClients`, `unmuteClients`, `verifyServerPassword`, `verifyChannelPassword`).
- **`@honeybbq/teamspeak/query`**: ServerQuery-only commands (`addQueryLogin`, `listQueryLogins`, `deleteQueryLogin`).
- **`@honeybbq/teamspeak/file/classic`** and **`@honeybbq/teamspeak/file/s3`**: classic TCP and TS6 S3 file/avatar/icon commands.

Each command is addressed by branded ids, so a `ChannelID` cannot be passed where a `ClientID` is meant. The constructors — `asChannelID(5)`, `asClientID(3)` and the rest — throw a `RangeError` for anything but an integer in the id's wire range: 0–65535 for a `ClientID` (and the file transfer ids in `@honeybbq/teamspeak/file/classic`), 0–2^32−1 for a `PermissionID` (an `IconID` also takes the signed form), 0–2^64−1 for the `bigint` ids. Required arguments are positional; everything optional goes in one options object, always the last argument, which also carries `signal` and `timeoutMs` to abandon the command or bound how long it waits.

```typescript
import {
  listChannels,
  createChannel,
  moveClient,
  kickClient,
  sendChannelMessage,
  addServerGroupPermission,
  iterateClientDatabase,
  permissionByName,
  PermissionName,
  Codec,
  Reason,
} from "@honeybbq/teamspeak";
import { setQueryLogin } from "@honeybbq/teamspeak/client";

const channels = await listChannels(client, {
  signal: AbortSignal.timeout(5_000),
});

const cid = await createChannel(client, {
  name: "Lounge",
  topic: "the quiet one",
  codec: Codec.OpusVoice,
  isPermanent: true,
});

await moveClient(client, client.clientID, cid, {
  password: "channel-password",
});
await sendChannelMessage(client, "hello");
await kickClient(client, someone, Reason.KickChannel, {
  reasonMessage: "take a break",
});

await addServerGroupPermission(client, sgid, permissionByName(PermissionName.ClientTalkPower), 50, {
  skip: true,
});

for await (const entry of iterateClientDatabase(client)) {
  console.log(entry.nickname, entry.lastConnectedAt);
}

// Voice-only command exported from `@honeybbq/teamspeak/client`
const password = await setQueryLogin(client, "bot-query");
```

`getOwnPermission` reads one of this connection's own permissions, resolved across groups, channels and client settings; `getOwnPermissions` reads a list in one command and answers in the order asked. Both need `b_client_permissionoverview_own`.

A command that sends content — `createChannel`'s channel, `editChannel`'s settings, `updateClient`, `editClient`, `editClientDatabase`, `addBan`'s `BanFields` — takes it as its own argument, and `{ signal, timeoutMs }` as a separate one after it: set among the content, they are not read.

Options objects use camelCase names (`maxClients` for `channel_maxclients`), and only the fields you set are sent: an unset field leaves the setting alone, while `""` sends it empty — `editChannel(client, cid, { password: "" })` clears a password. A key an options type does not name is never sent. The exceptions are `editServer` and `editInstance`, which take the raw `virtualserver_*` and `serverinstance_*` properties as `getServerInfo` reports them; `PropertyName` names the keys. A value there may be a string, a number or a boolean (sent as 1 or 0), so a table's constant goes in as it is: `editServer(client, { [PropertyName.VirtualServerHostBannerMode]: BannerMode.AdjustKeepAspect })`.

Results are camelCase too. Timestamps are `Date`s (`undefined` where the server sends 0 for "never"), durations are milliseconds with an `Ms` suffix (`idleTimeMs`, `durationMs`), and a permission is a `Permission`, built with `permissionByID` or `permissionByName`. Small enumerations — `GroupType`, `Codec`, `PrivilegeKeyType`, `LogLevel` and the rest — are objects of named values with a type of the same name. A parameter takes the type, so a typo does not compile; a result carries a plain `number` or `string`, since a server may send a value newer than the table.

The values are the server's own numbers and strings, so they are what to store: written to JSON or a database, they read back unchanged. What reads back is a plain `number` or `string` to TypeScript, and `isValueOf` checks it against a table and narrows it before it is passed as a parameter:

```ts
import { BannerMode, editChannel, isValueOf } from "@honeybbq/teamspeak";

if (!isValueOf(BannerMode, saved.bannerMode)) throw new Error("unknown banner mode");
await editChannel(client, cid, { bannerMode: saved.bannerMode });
```

| Entry / Module                                                                                    | Covers                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.` (`channels`, `clients`, `server`, `instance`, `groups`, `moderation`, `credentials`, `icons`) | Channels, clients, client database, virtual server & instance settings, API keys, groups, permissions, privilege keys, icon assignment (`set*Icon`), bans, complaints, offline/text messages, logs |
| `./client` (`voice`)                                                                              | `setQueryLogin`, `getServerVariables`, `getChannelDescription`, channel subscriptions, client mute/unmute, password verification                                                                   |
| `./query` (`credentials`)                                                                         | `addQueryLogin`, `listQueryLogins`, `deleteQueryLogin`                                                                                                                                             |
| `./file/classic`                                                                                  | Classic TCP (30033) file transfers, directory management, channel-0 avatars/icons                                                                                                                  |
| `./file/s3`                                                                                       | TeamSpeak 6 S3 presigned HTTPS file transfers, channel-0 S3 avatars/icons (`@experimental`)                                                                                                        |

Many of these commands are answered over the voice protocol with a notification rather than data rows — `servergrouplist` with `notifyservergrouplist`, `ftinitupload` with `notifystartupload` after the command has already succeeded. The client pairs each answer with its command, so this is invisible to callers; [voice-protocol-responses.md](voice-protocol-responses.md) has the measured table. A refusal is always thrown, never returned as an empty result. A list or find with nothing to report answers `[]`. A command that exists to return something — `createChannel`'s id, `initFileUpload`'s key, `getClientProperties`'s fields — throws a `NoDataError` when the server answers without it, rather than returning an id of 0 or an empty object.

For anything outside the typed set, `client.exec(line, { signal?, timeoutMs? })` sends a raw command line and resolves to the rows that answer it.

## File Transfers

Classic file transfers (TCP port 30033) live in **`@honeybbq/teamspeak/file/classic`** (1.0 Stable). Every function accepts any `FileClient` — a voice `Client`, or a `QueryClient` connected via `tcpQuery` or `sshQuery` (WebQuery refuses every file command). Because both `Client` and TCP/SSH `QueryClient` expose `remoteHost`, `uploadFile` and `downloadFile` dial the right file-transfer host automatically; pass `{ host }` only to override it or when using a custom executor without `remoteHost`.

```typescript
import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { asChannelID, fromNodeWritable } from "@honeybbq/teamspeak";
import {
  FileTransfer,
  downloadFile,
  listFilesRecursive,
  uploadFile,
} from "@honeybbq/teamspeak/file/classic";

// Stateless one-call helpers
await uploadFile(client, asChannelID(1), "/docs/notes.txt", data);
const bytes = await downloadFile(client, asChannelID(1), "/docs/notes.txt");
const tree = await listFilesRecursive(client, asChannelID(1), "/", { maxDepth: 4 });

// Stream from disk (`fs.ReadStream` satisfies `AsyncIterable<Uint8Array>` / `ByteSource`)
const { size } = await stat("archive.tar.gz");
await uploadFile(client, asChannelID(1), "/archive.tar.gz", createReadStream("archive.tar.gz"), {
  size,
  overwrite: true,
});

// Stream to disk using `fromNodeWritable` (or any Web `WritableStream<Uint8Array>`)
const out = createWriteStream("archive.tar.gz");
await downloadFile(client, asChannelID(1), "/archive.tar.gz", {
  dest: fromNodeWritable(out),
});
out.end();
```

To bind defaults (`dialer`, `host`, `idleTimeoutMs`, `maxSize`, `trace`) once at startup — for instance when routing all file transfers through a SOCKS proxy or custom TLS tunnel — wrap the client in a `FileTransfer` handle:

```typescript
import { createConnection } from "node:net";
import { FileTransfer, fromNodeSocket } from "@honeybbq/teamspeak/file/classic";

const files = new FileTransfer(client, {
  dialer: async (host, port) => fromNodeSocket(createConnection({ host, port })),
  idleTimeoutMs: 60_000,
});

await files.upload(cid, "/docs/notes.txt", data, { overwrite: true });
const downloaded = await files.download(cid, "/docs/notes.txt");
```

`downloadFile` takes `{ dest }` (a Web `WritableStream<Uint8Array>`, `ByteSink`) instead of buffering the file in memory. `fromNodeWritable(stream)` from `@honeybbq/teamspeak` adapts any Node `Writable` with zero `node:*` imports, respects `"drain"` backpressure, and deliberately does not call `stream.end()` so one stream can accept multiple downloads. In-memory downloads refuse files over `maxSize` (256 MiB by default), stopping the negotiated transfer on the server. `uploadFile` accepts any `ByteSource` (`Uint8Array`, `Blob`, `ReadableStream<Uint8Array>`, or `AsyncIterable<Uint8Array>`), resolves once the server closes the transfer connection (confirming receipt), and fails a stream that yields fewer or more bytes than `size`.

Both directions resume. `uploadFile(..., { resume: true })` asks the server how much of an interrupted upload it kept and sends the rest of `data` (pass the whole file); `downloadFile(..., { seekPosition })` fetches from that offset to the end.

To control negotiation and data transfer separately:

```typescript
import {
  downloadFileData,
  initFileDownload,
  initFileUpload,
  uploadFileData,
} from "@honeybbq/teamspeak/file/classic";

const up = await initFileUpload(client, cid, "/notes.txt", BigInt(data.length));
await uploadFileData(client.remoteHost!, up, data);

const down = await initFileDownload(client, cid, "/notes.txt");
await downloadFileData(client.remoteHost!, down, destSink);
```

`info.size` and `info.seekPosition` fix how many bytes move: `data` for `uploadFileData` starts at `seekPosition` and must yield exactly `size - seekPosition` bytes. An upload does not replace an existing file unless passed `{ overwrite: true }`.

| Function                                            | Description                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------- |
| `initFileUpload(client, cid, path, size, options?)` | Negotiate an upload (`ftinitupload`)                                         |
| `initFileDownload(client, cid, path, options?)`     | Negotiate a download (`ftinitdownload`)                                      |
| `dialFileTransfer(host, port, key, options?)`       | Dial the file transfer port and send the key, returning `FileTransferStream` |
| `uploadFileData(host, info, data, options?)`        | Transfer upload bytes over TCP                                               |
| `downloadFileData(host, info, dest, options?)`      | Receive download bytes into a `ByteSink`                                     |
| `uploadFile` / `downloadFile`                       | Negotiate and transfer in one call                                           |
| `listFiles` / `listFilesRecursive` / `getFileInfo`  | Inspect channel files and directories                                        |
| `createDirectory` / `deleteFile` / `renameFile`     | Manage channel files and directories                                         |
| `listActiveTransfers` / `stopFileTransfer`          | Inspect or cancel active transfers on the server                             |

The transfer functions take `FileTransferOptions`:

| Option          | Description                                                                                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signal`        | An `AbortSignal` that abandons the transfer; rejects with the signal's reason                                                                               |
| `dialer`        | A `FileTransferDialer` `(host, port, { signal }) => Promise<FileTransferStream>` replacing the default TCP dialer (wrap Node sockets with `fromNodeSocket`) |
| `trace`         | Hooks called at each milestone (`dialStart`, `dialDone`, `progress`, `done`, `failed`); none sees the transfer key                                          |
| `idleTimeoutMs` | Longest time in milliseconds without moving a byte, key write included. Default `30_000`; `0` disables it                                                   |

A transfer that goes idle for `idleTimeoutMs` fails with a `FileTransferError` whose `cause` is a `TimeoutError`, and its connection is closed. A download that sends more bytes than the negotiated size, or ends short of it, fails with a `FileTransferError` too; bytes past the announced size are never written.

### Avatars and icons (Classic)

Channel-0 classic avatar and icon transfer helpers live in `@honeybbq/teamspeak/file/classic` (and on `FileTransfer`), while pure naming/hashing and icon-assignment commands (`avatarFileName`, `iconIDOf`, `iconFileName`, `setChannelIcon`, `setServerIcon`, `setServerGroupIcon`, `setChannelGroupIcon`, `setClientIcon`) live in `@honeybbq/teamspeak`:

```typescript
import { setChannelIcon } from "@honeybbq/teamspeak";
import {
  downloadAvatar,
  downloadIcon,
  removeAvatar,
  removeIcon,
  uploadAvatar,
  uploadIcon,
} from "@honeybbq/teamspeak/file/classic";

// `uploadAvatar` requires an `AvatarOwnerClient` (e.g. voice `Client` with `uid`)
const avatarMd5 = await uploadAvatar(client, avatarBytes);
const fetchedAvatar = await downloadAvatar(client, client.uid); // Uint8Array | undefined
await removeAvatar(client);

// Icons are keyed by unsigned CRC-32 `IconID`
const iconID = await uploadIcon(client, iconBytes);
await setChannelIcon(client, cid, iconID);
const fetchedIcon = await downloadIcon(client, iconID); // Uint8Array | undefined
await removeIcon(client, iconID);
```

`classicAvatarPath(uid)` (`/<avatarFileName(uid)>`) and `classicIconPath(id)` (`/<iconFileName(id)>`) build channel-0 classic paths when calling low-level `ft*` commands directly (`iconFileName(id)` returns the bare `icon_<id>` without a leading slash).

## S3 File Transfer

A TeamSpeak 6 server started with S3 file transfer keeps channel files in an S3-compatible bucket and says so: `client.serverCapabilities.extensions` includes `ServerExtension.S3` (`"s3"`). The client asks the server for a presigned URL over the voice connection and moves the bytes with an HTTPS request to the storage, not through the file transfer port. Everything S3 lives in **`@honeybbq/teamspeak/file/s3`** (`@experimental`, zero `node:*` imports):

```typescript
import { ServerExtension, asChannelID } from "@honeybbq/teamspeak";
import {
  S3Files,
  deleteS3File,
  downloadS3File,
  listS3Files,
  uploadS3File,
} from "@honeybbq/teamspeak/file/s3";

if (client.serverCapabilities.extensions.includes(ServerExtension.S3)) {
  // Stateless helpers
  await uploadS3File(client, asChannelID(1), "/docs/notes.txt", data);
  const files = await listS3Files(client, asChannelID(1)); // [{ path: "/docs/notes.txt", size: 12n, modifiedAt }]
  const bytes = await downloadS3File(client, asChannelID(1), "/docs/notes.txt");
  await deleteS3File(client, asChannelID(1), "/docs/notes.txt");

  // Or bind `fetch`, `allowInsecureHttp`, and `maxSize` once via `S3Files`
  const s3 = new S3Files(client, { maxSize: 64 * 1024 * 1024 });
  await s3.upload(asChannelID(1), "/docs/report.bin", bytes);
}
```

On a server that does not name `s3` they reject with an `S3UnsupportedError` before sending anything: TeamSpeak 3 would leave the commands unanswered. Control-plane commands run on a voice `Client` (`S3CapableClient`) only; WebQuery refuses them. The classic file commands still work on such a server and reach a separate store: a file uploaded one way is not listed the other.

`uploadS3File` signs the upload (`initS3FileUpload`), sends the file to the storage (`uploadS3FileData`, returning `S3UploadResult` with `{ etag }` when sent) and tells the server it is stored (`completeS3FileUpload`, taking `CompleteS3UploadOptions`). The last step matters: the server lists a channel's files from a cached copy and refreshes from storage only when told an upload is done. `data` can be any `ByteSource`: `Uint8Array`, `Blob` (`fs.openAsBlob(file)` streams a file from disk), `ReadableStream<Uint8Array>`, or `AsyncIterable<Uint8Array>` with `{ size }`; the storage refuses a body whose length does not match the signed URL. An upload replaces a file already at the path.

`downloadS3File` takes `{ dest }` (`ByteSink`, e.g. a Web `WritableStream<Uint8Array>` or `fromNodeWritable(nodeWritable)`), refuses an in-memory download over `maxSize` (256 MiB by default), and resumes from `{ seekPosition }` with an HTTP range request. A file that is not there is an `S3TransferError` with `status` 404.

Because `@honeybbq/teamspeak/file/s3` has zero `node:*` imports, `uploadS3FileData` and `downloadS3FileData` also run directly in Browsers, Edge functions, Cloudflare Workers, Deno, and Bun using `S3FileUploadInfo` / `S3FileDownloadInfo` signed by your Node backend.

Paths run from the channel's root; there are no directories, only paths, but uploading into a directory the server does not list yet needs directory create power as well as upload power. A path with an empty, `.` or `..` segment, a control character or a slash at its end is refused with a `TypeError`: the server signs the path as given, and a URL parser would change it.

### Egress security and presigned URLs

A presigned URL is a bearer credential for its file until it expires (300 seconds by default, the server's `s3ft-presigned-url-expiration`): keep `info.url` out of logs. No error message carries it. Every storage request enforces an SSRF egress guard:

- Only `https:` URLs are allowed by default; pass `{ allowInsecureHttp: true }` (or set it on `S3Defaults`) only for trusted local/isolated HTTP storage. Non-HTTP(S) schemes (`file:`, `data:`) are always rejected with `S3TransferError`.
- Requests always pass `credentials: "omit"` and `redirect: "error"`, and any `3xx` / `opaqueredirect` response is rejected with `S3TransferError` without following a redirect.
- Pass `{ fetch }` (or bind it on `new S3Files(client, { fetch })`) to route through a proxy, trust a private CA, or observe requests.

| Function                                    | Description                                             |
| ------------------------------------------- | ------------------------------------------------------- |
| `initS3FileUpload(client, cid, path, size)` | Sign an upload                                          |
| `uploadS3FileData(info, data, options?)`    | `PUT` the file to the storage; returns `S3UploadResult` |
| `completeS3FileUpload(client, info, opts?)` | Tell the server the upload is stored                    |
| `initS3FileDownload(client, cid, path)`     | Sign a download                                         |
| `downloadS3FileData(info, dest, options?)`  | `GET` the file from the storage into a `ByteSink`       |
| `uploadS3File` / `downloadS3File`           | Full upload or download workflow in one call            |
| `listS3Files(client, cid)`                  | Every file in the channel's area                        |
| `deleteS3File(client, cid, paths)`          | Delete one file, or several in one command              |
| `renameS3File(client, cid, from, to)`       | Rename or move a file within the channel                |
| `renameS3Files(client, cid, renames)`       | Rename several files in one command                     |

### Renaming

The server renames a file by copying it in the storage and deleting the old one; a file already at the new path is replaced (requiring delete power from TeamSpeak 6 6.0.0-beta15 on), and there is no move to another channel. TeamSpeak 6 6.0.0-beta15 signs the copy request properly, so renames work on signature-verifying storages such as RustFS (earlier `6.0.0-beta13.1` / `beta14` servers left `x-amz-copy-source` unsigned, causing signature-checking storages to refuse the copy). Renaming a path onto itself is refused with `ServerError` 2054 on 6.0.0-beta15+, and a missing source rejects with `S3TransferError`. A batch is answered once, for its last rename: `renameS3Files` resolves when that one was done and rejects when it was not, whatever became of the others.

### Avatars and icons (S3)

`uploadS3Avatar`, `downloadS3Avatar` and `removeS3Avatar`, and `uploadS3Icon`, `downloadS3Icon` and `removeS3Icon` (and the corresponding methods on `S3Files`) address channel 0's S3 file area. Unlike classic file transfer — where the server renames an avatar for the uploader and maps `/icon_<id>` into `icons/` — S3 presigning uses the requested key verbatim as the object path:

- Avatars live at channel 0's root: `s3AvatarPath(uid)` (`/<avatarFileName(uid)>`).
- Icons live under channel 0's `icons` directory: `s3IconPath(id)` (`/icons/<iconFileName(id)>`, i.e. `/icons/icon_<id>`), matching the official TeamSpeak 6 client.

`uploadS3Avatar` computes the image MD5 in pure JS and sets `client_flag_avatar`, just as `uploadAvatar` does; `removeS3Avatar` deletes the object and clears the flag. A download of an avatar or icon that is not there resolves to `undefined`. The limits are the classic ones (`i_client_max_avatar_filesize`; `b_icon_manage` and `i_max_icon_filesize` for icons, plus `i_ft_directory_create_power` when channel 0 already holds other files and has no `/icons/` entry yet), refused with 2049 when signing. S3 avatars and icons are a store apart from the classic ones, as files are.

### Errors

A refusal by the server is the `ServerError` it sends: 2049 (invalid file permissions) for an upload or download without the power (or replacing an existing file on upload without delete power on 6.0.0-beta15+), 2568 (insufficient client permissions) for a list without browse power, a delete or rename without the power, or renaming onto an existing file without delete power, and 2054 (invalid file path) for server-disallowed characters or renaming a path onto itself. A failed storage request, an egress guard refusal, or a server that reports its own request to the storage failed is an `S3TransferError` (which extends `TeamspeakError` directly) carrying the HTTP `status` and the storage's error `code` when there was an answer.

## Identity

```typescript
import { UIDAlgorithm, uidAlgorithmForVersion } from "@honeybbq/teamspeak";
import { generateIdentity, parseIdentity, uidFromPublicKey } from "@honeybbq/teamspeak/client";

// Generate a new identity with security level 8
const identity = await generateIdentity(8);

// Export to string for persistent storage
const exported = identity.export();

// Import from a previously exported string
const restored = parseIdentity(exported);

// Raise the security level (CPU-intensive). Identities are immutable: this
// returns a new one with the same key.
const stronger = await identity.upgradeToLevel(10, { signal });

// The unique identifier, hashed as a TS3 (sha1) or TS6 (sha256) server does
const algo = uidAlgorithmForVersion("6.0.0-beta13.1"); // UIDAlgorithm.SHA256
const uid = identity.uid(algo); // or uidFromPublicKey(identity.publicKey(), UIDAlgorithm.SHA256)
```

The private key never leaves the identity except through `export()`: `toString()`, `toJSON()` and `util.inspect()` describe it without the key. `parseIdentity` takes exactly what `export()` writes — the key as canonical base64 of at most 32 bytes, a colon, and a decimal offset that fits in 64 bits — and throws an `InvalidIdentityError` for anything else.
