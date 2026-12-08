# Design

The conventions below hold across the whole package. Each is stated once here.

## Narrow ports and Web Streams

Every subsystem takes the narrowest structural interface it actually needs rather than importing concrete sibling classes. That keeps the seven entry points in a Depth-1 Star DAG (zero cross-imports between subpaths) and lets non-Node runtimes, proxies, and test doubles plug in without inheriting Node internals:

| Subpath                            | Narrow ports & stream primitives                                                                | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@honeybbq/teamspeak`              | `CommandExecutor`, `ByteSource`, `ByteSink`, `fromNodeWritable`                                 | Shared command execution and Web Streams (`Uint8Array \| Blob \| ReadableStream<Uint8Array> \| AsyncIterable<Uint8Array>`, `WritableStream<Uint8Array>`). `fromNodeWritable` adapts any Node `Writable` with zero `node:*` imports, honours `"drain"` backpressure, and never calls `stream.end()` on close so one stream can receive multiple sequential downloads.                                                   |
| `@honeybbq/teamspeak/query`        | `QueryTransportDescriptor`, `QueryTransport`, `QueryStream`, `TcpConnector`, `SshClient`        | Transport dependency inversion (`webQuery`, `tcpQuery`, `sshQuery`, or custom descriptors). Descriptors declare `supportsNotifications`, `remoteHost`, and `onSessionOpen` (where `tcpQuery` replays `login` on reconnect). `TcpConnector` returns `QueryStream` rather than a Node `Duplex`.                                                                                                                          |
| `@honeybbq/teamspeak/file/classic` | `FileClient`, `AvatarOwnerClient`, `FileTransferStream`, `FileTransferDialer`, `fromNodeSocket` | `FileClient` requires only `CommandExecutor` + optional `remoteHost` (satisfied by both `Client` and TCP/SSH `QueryClient`). `AvatarOwnerClient` adds `uid`. `FileTransferStream` is a 4-member Web Streams channel (`readable`, `writable`, optional `localAddr`, `close()`), isomorphic to `Deno.TcpConn` and Cloudflare Sockets; `fromNodeSocket` adapts a Node TCP socket structurally with zero `node:*` imports. |
| `@honeybbq/teamspeak/file/s3`      | `S3CapableClient`, `S3AvatarClient`                                                             | `S3CapableClient` requires `CommandExecutor` + `serverCapabilities`; `S3AvatarClient` adds `uid`. The HTTPS data-plane helpers (`uploadS3FileData`, `downloadS3FileData`) need no client at all and consume backend-signed `S3FileUploadInfo`/`S3FileDownloadInfo` in any runtime with `fetch`.                                                                                                                        |
| `@honeybbq/teamspeak/stream`       | `StreamsClient`                                                                                 | Minimal event + `CommandExecutor` + `serverCapabilities` surface for TeamSpeak 6 P2P signalling.                                                                                                                                                                                                                                                                                                                       |

## Bound handles vs stateless functions

Both file transfer subpaths offer **stateless free functions** alongside a **bound session handle**:

- **`FileTransfer<C>`** (`@honeybbq/teamspeak/file/classic`): binds `client` plus `FileTransferDefaults` (`dialer`, `host`, `idleTimeoutMs`, `maxSize`, `trace`) once at your application's composition root.
- **`S3Files<C>`** (`@honeybbq/teamspeak/file/s3`): binds `client` plus `S3Defaults` (`fetch`, `allowInsecureHttp`, `maxSize`) once at your application's composition root.

Why both? Stateless functions (`uploadFile`, `downloadFile`, `uploadS3File`, `downloadS3File`, …) are concise for scripts and let data-plane calls (`uploadS3FileData`, `downloadS3FileData`, `uploadFileData`, `downloadFileData`) run decoupled from any `Client`. In applications that enforce a proxy, custom TLS trust store, or multi-tenant egress policy, passing `{ dialer }` or `{ fetch }` on every call is error-prone: omitting it once silently falls back to direct egress. Constructing a single `new FileTransfer(client, { dialer })` or `new S3Files(client, { fetch })` at startup closes that ambient-authority bypass.

Both handles preserve type-level safety for avatar operations: `uploadAvatar` (classic) and `uploadAvatar`/`removeAvatar` (S3) use a `this` parameter constraint (`FileTransfer<AvatarOwnerClient>`, `S3Files<S3AvatarClient>`), so they are callable on a voice `Client` (which carries `uid`) and rejected at compile time on a `QueryClient`.

## Live server state (`ServerView` & `ViewServer`)

`client.view` maintains a live in-memory view of channels (`ChannelTree`), clients, groups, and virtual-server settings (`client.view.server`).

`ViewServer` exposes common mutable virtual-server settings as typed properties (`name`, `phoneticName`, `iconID`, `bannerURL`, `bannerImageURL`, `bannerMode`, `bannerIntervalMs`, `welcomeMessage`, `maxClients`, `reservedSlots`, `codecEncryptionMode`, `hostMessage`, `hostMessageMode`, `hostButtonURL`, `hostButtonImageURL`, `hostButtonTooltip`, `defaultServerGroup`, `defaultChannelGroup`, `defaultChannelAdminGroup`) alongside `raw: Readonly<Record<string, string>>`, which preserves every `virtualserver_*` wire field the view has observed (including unknown or future server keys) without exposing a raw untyped dictionary as the primary API.

## Errors

An error is one of two kinds:

- **A refusal the server reports.** It is a `ServerError` carrying the server's numeric `code`, its text as `serverMessage`, and `extraMessage`, `failedPermissionID` and `failedPermission` (WebQuery's name for it) when the server names them.
- **A condition the SDK detects itself**: not connected, no data, a timeout, a failed handshake, a failed file transfer. Each has its own class.

Every error the SDK throws on purpose extends `TeamspeakError`, so `instanceof TeamspeakError` tells its failures from anything else. A failure that wraps another keeps it in `cause`. Match a refusal by `error.code` against `ErrorCode`, and everything else by class:

```typescript
import {
  ErrorCode,
  NotConnectedError,
  ServerError,
  TeamspeakError,
  asChannelID,
  moveClient,
} from "@honeybbq/teamspeak";

try {
  await moveClient(client, client.clientID, asChannelID(5), {
    password: "wrong",
  });
} catch (err) {
  if (err instanceof ServerError && err.code === ErrorCode.ChannelInvalidPassword) {
    // ask for the password again
  } else if (err instanceof NotConnectedError) {
    // the connection is gone
  } else if (err instanceof ServerError) {
    console.log(err.code, err.serverMessage, err.extraMessage, err.failedPermissionID);
  } else if (err instanceof TeamspeakError) {
    console.log(err.name, err.message, err.cause);
  } else {
    throw err;
  }
}
```

`ErrorCode` names the server's codes as constants. It is the table `errcode` is in the Go SDK, with the same numbers. A server may send a code it does not name, so `code` is a plain `number`. `instanceof` also works between two installed copies of the package.

Errors live with the entry point that produces them, and every subpath error extends `TeamspeakError` directly (no cross-subpath inheritance):

| Entry point                                                | Errors                                                                                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@honeybbq/teamspeak` (shared by every connection)         | `TeamspeakError`, `ServerError`, `CommandTimeoutError`, `NotConnectedError`, `AlreadyConnectedError`, `NoDataError`                                                                         |
| `@honeybbq/teamspeak/client` (voice only)                  | `ConnectionTimeoutError`, `ConnectionStalledError`, `HandshakeError` and its `PuzzleTooHardError`, `InvalidAddressError`, `InvalidIdentityError`, `RemovedError` (kick, ban or server stop) |
| `@honeybbq/teamspeak/file/classic` (classic file transfer) | `FileTransferError`                                                                                                                                                                         |
| `@honeybbq/teamspeak/file/s3` (S3 file transfer)           | `S3TransferError`, `S3UnsupportedError`                                                                                                                                                     |
| `@honeybbq/teamspeak/stream` (streams only)                | `StreamsUnsupportedError`, `StreamJoinDeniedError`, `StreamEndedError`, `StreamPayloadTooLargeError`, `StreamTransportUnsupportedError`                                                     |
| `@honeybbq/teamspeak/query` (query only)                   | `QueryAuthError`, `GuestAccessError`, `SshHostKeyError`, `MissingDependencyError`, `LineTooLongError`, `WebQueryHttpError`                                                                  |

A call that is given a value it cannot use, such as an out-of-range id or an option that contradicts another, throws the language's own `TypeError` or `RangeError` before anything is sent. Those are not `TeamspeakError`s: they are a bug in the caller, not a condition to handle. `WebQueryHttpError` carries the HTTP `status`; a refusal the server itself reports is a `ServerError` over every transport.

**Cancellation.** An aborted `signal` is the caller's own cancellation, not an SDK error. `connect()`, the typed commands, `exec`, file transfers and `events()` reject with the signal's `reason` itself, unwrapped: a `DOMException` named `AbortError` after a bare `abort()`, a `TimeoutError` after `AbortSignal.timeout()`, or whatever value was passed to `abort(reason)`. A signal that is already aborted rejects before anything is sent. Aborting a `connect()` abandons the attempt and leaves the client disconnected; a command that was given up on may still have taken effect on the server. The signal and the command's own `timeoutMs` are separate: when `timeoutMs` (ten seconds by default) passes first, the command rejects with a `CommandTimeoutError`.

**No data.** `NoDataError` means the command succeeded but its answer lacked the data it exists to return, such as the id of a channel just created. Treat the command as having taken effect and do not retry it blindly, or it creates a second object or is refused as a duplicate. `createChannel` and the group commands look the new object up themselves and throw it only when nothing matches. A list that comes back empty is `[]`, not this error.

## Ids

Every kind of id is a branded type: `ChannelID`, `ClientID`, `ClientDBID`, `ServerGroupID`, `ChannelGroupID`, `PermissionID`, `IconID`, `ServerID`, `BanID`, `MessageID`, `APIKeyID` (plus `UID` and `ChannelUID` as branded strings) in `@honeybbq/teamspeak`, and `ClientFileTransferID` and `ServerFileTransferID` in `@honeybbq/teamspeak/file/classic`. The brand costs nothing at runtime, and passing the wrong kind is a compile error. Make one with its constructor, which throws a `RangeError` for a value outside the id's wire range:

```typescript
import { asChannelID, asClientID, moveClient } from "@honeybbq/teamspeak";

const cid = asChannelID(5); // or asChannelID(5n)
await moveClient(client, client.clientID, cid);
// moveClient(client, cid, client.clientID) does not compile.
const clid = asClientID(3);
```

`ClientID`, `PermissionID`, `IconID`, `ClientFileTransferID`, and `ServerFileTransferID` are `number`s. The ones the protocol makes 64 bits wide are `bigint`s: `ChannelID`, `ClientDBID`, `ServerGroupID`, `ChannelGroupID`, `ServerID`, `BanID`, `MessageID` and `APIKeyID`. Their constructors take a `number` or a `bigint`.

## Options and absent values

**Options.** Required arguments are positional. Everything optional is one options object, the last argument. A field that is not set is not sent: `undefined` leaves the setting alone and `""` sends it empty.

```typescript
import { editChannel } from "@honeybbq/teamspeak";

await editChannel(client, cid, {
  name: "Lounge",
  topic: "", // sent empty: clears the topic
  // password is not set: not sent, so the password stays as it is.
});
```

**Records.** In a record the server's answer fills in, an optional field is `undefined` when the server did not send it. That is not the same as `0` or `false`: `totalClients` is `undefined` in a `getChannelInfo` result, which does not carry it, and `0` in a `listChannels` result of an empty channel.

```typescript
import { getChannelInfo } from "@honeybbq/teamspeak";

const info = await getChannelInfo(client, cid);
if (info.totalClients !== undefined) console.log(info.totalClients, "clients");
```

**Durations and times** are numbers of milliseconds with an `Ms` suffix (`idleTimeMs`, `timeoutMs`) and `Date`. A `Date` field is `undefined` where the server sends 0 for "never". The Go SDK uses `time.Duration` and `time.Time`.

## Events

Each server event has a typed name (`"textMessage"`, `"clientEnter"`, ...; `EventName` has a constant for each), and `"notification"` delivers every notification as the server sent it, including those no typed event models. The notification arrives after the typed event it produced. `on()` returns a function that removes the listener; `events(name, { signal })` is the same as an async iterator.

```typescript
const off = client.on("textMessage", (message) => {
  console.log(message.invokerName, message.message);
});
off();

client.on("notification", (n) => console.log(n.name, n.params));
```

- **Order.** Listeners run one at a time, in the order the events arrived, so a listener may call the client and await an answer.
- **State.** The client updates its state, such as `client.view`, before it queues the event that reports the change, so a listener sees state at least as new as its event.
- **Voice** is an event here, with pull semantics through `events("voiceData")`: a buffer of its own for each consumer that drops its oldest frame when full and counts it in `dropped`. The Go SDK has no `voiceData` event; it has a `VoiceReceiver` instead, because Go delivers events from one goroutine that awaits each handler, so a slow handler would hold voice up, while JavaScript listeners are not awaited. The fields (`session`, `clientID`, `whisper`, `seq`, `codec`, `data`, `receivedAt`) and the semantics are the same.
- **A throw** in a listener does not stop the others. The exception is rethrown from a microtask, as an uncaught exception, as an EventEmitter listener's would be. The Go SDK recovers a panicking handler and logs it instead.
- **Middleware.** `eventMiddleware` sees each server event before the listeners and may pass it on, replace it or drop it; `connected`, `disconnected`, `kicked`, `voiceData` and the view events bypass it. `commandMiddleware` wraps the typed commands, and `lineMiddleware` every command line the client sends, which is where pacing belongs ([flood control](flood-control.md)).

## Stability

Stability is an **entry-point-level contract**. Stable 1.0 entry points never mix in `@experimental` symbols:

- **1.0 Stable** (breaking changes wait for 2.0): `@honeybbq/teamspeak`, `@honeybbq/teamspeak/client`, `@honeybbq/teamspeak/file/classic`, and `@honeybbq/teamspeak/versions`. This includes `ServerView` (`client.view`, `ViewServer`, view events), `ChannelTree`, `getServerVariables`, and the `previous` field of client-left and channel-deleted events.
- **`@experimental`** (may evolve in minor releases until their freeze conditions are met): `@honeybbq/teamspeak/query`, `@honeybbq/teamspeak/file/s3`, and `@honeybbq/teamspeak/stream`.

The open enumerations, `ErrorCode`, and the event maps may gain members in a minor release; give a `switch` over them a default case. See [Compatibility](compatibility.md) for each experimental entry's freeze conditions.

## Explicit non-goals

1. **No bundled media codecs or WebRTC transport stack.** The SDK does not include an Opus encoder/decoder or an `RTCPeerConnection` implementation.
2. **No automatic routing layer across classic TCP and TS6 S3 file transfers.** Classic and S3 stores are completely isolated on the server with incompatible directory and overwrite semantics. Callers check `ServerExtension.S3` and explicitly choose `@honeybbq/teamspeak/file/classic` or `@honeybbq/teamspeak/file/s3`.
3. **No implicit antiflood queue or automatic command retries.** Command pacing and retries are opt-in via `lineMiddleware` within a single caller-controlled timeout/signal budget ([flood control](flood-control.md)).
4. **No browser-direct CORS workaround for WebQuery.** Browser requests to WebQuery are governed by the TeamSpeak server's CORS headers. Non-Node support for `webQuery` targets Serverless/Edge/Workers backends and same-origin reverse proxies; browser use of `@honeybbq/teamspeak/file/s3` targets direct object-storage transfers using backend-signed `S3FileUploadInfo`/`S3FileDownloadInfo`.

## Server behaviour the SDK works around

The servers answer some commands in ways that differ between TeamSpeak 3 and 6 and between transports, and the SDK evens those out. The measured tables are in [voice-protocol-responses.md](voice-protocol-responses.md) and [serverquery-responses.md](serverquery-responses.md).
