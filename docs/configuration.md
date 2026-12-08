# Configuration

Options for the voice `Client`, `QueryClient`, classic `FileTransfer`, and `S3Files`, plus client versions, tracing, diagnostics, reconnection, custom transports, and server capabilities.

## Voice `ClientOptions`

```typescript
import { Client } from "@honeybbq/teamspeak/client";
import { consoleLogger } from "@honeybbq/teamspeak";

const client = new Client(identity, "ts.example.com", "Bot", {
  logger: consoleLogger, // silent unless set
  resolver: customResolver,
  commandMiddleware: [timing],
  lineMiddleware: [logNames],
  eventMiddleware: [filterMiddleware],
  serverPassword: process.env.TEAMSPEAK_SERVER_PASSWORD,
  defaultChannel: "Lobby",
  defaultChannelPassword: process.env.TEAMSPEAK_DEFAULT_CHANNEL_PASSWORD,
});
```

`ClientOptions` configures only the voice connection; classic file transfer dialing and defaults are configured on `FileTransfer` or per transfer call in `@honeybbq/teamspeak/file/classic`.

Address resolution — the built-in one or a custom `resolver` — has ten seconds in all: the `signal` a resolver is given aborts then, and the client connects to the address as given. Once connected, `client.address` keeps the original string passed to `new Client(...)`, while `client.remoteHost` exposes the resolved bare peer host (without port or IPv6 brackets, e.g. `"127.0.0.1"`, `"::1"`, or `"node4.hoster.net"`), or `undefined` when disconnected.

The built-in resolver is exported as `Resolver`, so an address can be resolved without a client, and `lookupTSDNS` asks one TSDNS server for a name's targets. An entry without a port means 9987 and the port `$PORT` means the port of the address being resolved; the resolver applies both, `lookupTSDNS` returns the entries as the server sent them.

`new Resolver({ nicknameLookup: true, nicknameService })` looks dot-less names up at `nicknameService`, an `http:` or `https:` URL, instead of at `named.myteamspeak.com`. `resolveSrv(name, { signal })` answers the resolver's SRV lookups, for DNS over HTTPS or another DNS server, and `fetch` the nickname lookup, for a proxy; both are also handy in tests.

```typescript
import { Resolver, lookupTSDNS } from "@honeybbq/teamspeak/client";

const addrs = await new Resolver().resolve("ts.example.com"); // [{ addr, source }, ...]
const targets = await lookupTSDNS("tsdns.example.com", "ts.example.com"); // ["1.2.3.4:9987"], or []
```

`commandMiddleware` wraps the typed commands: each middleware receives the request (its command name and parameters) with its options and returns the answering rows, so it can time, retry or answer a command itself. Raw `exec` and `execNoWait` lines do not pass through it. Shallow-copying `{ ...request }` inside middleware is safe: `Client.send` captures any internal voice response correlation spec before invoking the middleware chain.

```typescript
import type { CommandMiddleware } from "@honeybbq/teamspeak";

const timing: CommandMiddleware = (next) => async (request, options) => {
  const started = Date.now();
  try {
    return await next(request, options);
  } finally {
    console.log(request.command, Date.now() - started, "ms");
  }
};
```

`lineMiddleware` wraps every command line the client sends, closest to the wire: the typed commands once encoded, raw `exec` and `execNoWait` lines, and the client's own. It is where to pace commands against the server's antiflood or send a refused one again; the client does neither itself. The handshake's own lines and the goodbye of `disconnect()` do not pass. See [flood control](flood-control.md).

```typescript
import type { LineMiddleware } from "@honeybbq/teamspeak";

const logNames: LineMiddleware = (next) => (line, options) => {
  console.log(line.name); // not line.text, which can carry secrets
  return next(line, options);
};
```

Connection auth options:

- `serverPassword`: plain-text server password; sent as the TeamSpeak protocol hash during `clientinit`
- `defaultChannel`: default channel name requested during `clientinit`
- `defaultChannelPassword`: plain-text password for `defaultChannel`; sent as the TeamSpeak protocol hash
- `privilegeKey`: a privilege key to join with, sent as `client_default_token` in `clientinit`; the server adds the key's group and the key is spent. Sent on the first successful connection only, so a reconnection does not present a spent key again
- `metaData`: meta data to join with, sent as `client_meta_data` in `clientinit`: an opaque string other clients see in their record of this one. It is sent again on every reconnection; `updateClient({ metaData })` changes it while connected
- `nicknameLookup`: look a dot-less address up as a server nickname at `named.myteamspeak.com`, as the TeamSpeak application does. Off by default, since it sends the name to a third party; ignored with a custom `resolver`

## `QueryClientOptions`

`QueryClient` (`@honeybbq/teamspeak/query`) takes a required `transport: QueryTransportDescriptor` constructed by `webQuery(...)`, `tcpQuery(...)`, `sshQuery(...)`, or your own descriptor:

```typescript
import {
  QueryClient,
  defaultQueryShouldRetry,
  tcpQuery,
  webQuery,
} from "@honeybbq/teamspeak/query";

const tcp = new QueryClient({
  transport: tcpQuery({
    host: "ts.example.com",
    port: 10011,
    login: { name: "serveradmin", password: process.env.QUERY_PASSWORD! },
  }),
  server: { id: 1 },
  nickname: "admin-bot",
  events: { categories: ["textserver", "textprivate"] },
  reconnect: { shouldRetry: defaultQueryShouldRetry },
});

const web = new QueryClient({
  transport: webQuery({
    url: "https://ts.example.com:10443",
    apiKey: process.env.TEAMSPEAK_API_KEY!,
  }),
  server: { id: 1 },
});
```

See [ServerQuery](serverquery.md) for SSH host-key options, guest mode, and custom `TcpConnector` / `SshConnection` seams.

## Classic `FileTransferDefaults`

Bind classic TCP file transfer policy once via `new FileTransfer(client, defaults)` from `@honeybbq/teamspeak/file/classic`:

| Field           | Default                                | Description                                                                                                                      |
| --------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `dialer`        | `#file-dialer` (`node:net` on Node.js) | Custom `FileTransferDialer` `(host, port, { signal }) => Promise<FileTransferStream>` for proxies, tunnels, or non-Node runtimes |
| `host`          | `client.remoteHost`                    | Fallback bare host for the file transfer port (`30033`), used when `client.remoteHost` is `undefined` or to override it          |
| `idleTimeoutMs` | `30_000`                               | Maximum milliseconds a transfer may go without moving a byte (`0` disables it)                                                   |
| `maxSize`       | `268_435_456` (256 MiB)                | Maximum bytes buffered in memory when downloading without a `dest` `ByteSink`                                                    |
| `trace`         | none                                   | Default `FileTransferTrace` hooks (`dialStart`, `dialDone`, `progress`, `done`, `failed`)                                        |

## S3 `S3Defaults` and egress guard

Bind TeamSpeak 6 S3 policy once via `new S3Files(client, defaults)` from `@honeybbq/teamspeak/file/s3`:

| Field               | Default                 | Description                                                                                                |
| ------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `fetch`             | `globalThis.fetch`      | Custom `fetch` implementation for proxies, custom CAs, telemetry, or tests                                 |
| `allowInsecureHttp` | `false`                 | Allow presigned `http:` URLs in addition to `https:` (enable only for trusted local/isolated HTTP storage) |
| `maxSize`           | `268_435_456` (256 MiB) | Maximum bytes buffered in memory when downloading without a `dest` `ByteSink`                              |

Every S3 data-plane request (`uploadS3FileData`, `downloadS3FileData`, and the high-level helpers) enforces an **SSRF egress guard** before and after calling `fetch`:

- **Scheme validation**: only `https:` is allowed by default (`http:` requires `allowInsecureHttp: true`). Non-HTTP(S) schemes (`file:`, `data:`, invalid URLs) are always rejected with `S3TransferError` before `fetch` is invoked.
- **No ambient credentials**: `credentials: "omit"` is always passed to `fetch`.
- **No redirects**: `redirect: "error"` is always passed to `fetch`, and any `3xx` or `opaqueredirect` response returned by a custom `fetch` is cancelled and rejected with `S3TransferError` (zero second-hop requests).
- **URL redaction**: presigned URLs are bearer credentials and are never included in error messages.

## Client version

By default `clientinit` sends a recent Windows version. The `version` option sends another, and `@honeybbq/teamspeak/versions` has one export for each version that is known to work, named `<Platform>_<version>_<build>`:

```typescript
import { Client } from "@honeybbq/teamspeak/client";
import { Windows_3_6_2_1695203293 } from "@honeybbq/teamspeak/versions";

const client = new Client(identity, "ts.example.com", "Bot", {
  version: Windows_3_6_2_1695203293,
});
```

A `ClientVersion` is a platform, a version string and a signature, and only the ones in that entry carry a signature a server accepts. A server refuses a build below its configured minimum, so an old version fails to connect on a server that has raised it. `new Client` throws when a field is empty or the signature is not the base64 of 64 bytes. Importing `@honeybbq/teamspeak/client` does not load the table; only the entry you import it from does.

## Tracing

`trace` takes hooks that are called at each milestone of the client's life, for timing, metrics, logs or a progress display. For each connection attempt, the one `connect()` starts and each one the reconnect loop makes, the milestones come in this order: `resolveStart`, `resolveDone`, `connectStart`, `connectDone`, `handshakeDone`, `sessionStart`, `welcomeDone`. An attempt that never gets a session ends with `attemptFailed` instead, which says in which phase (`"open"`, `"handshake"` or `"join"`) and why. When a session ends, `sessionEnd` is called with the cause (`undefined` after `disconnect()`), preceded on a `disconnect()` by `disconnectStart` and `disconnectDone`, which says whether the server acknowledged the goodbye. `reconnectScheduled` fires when the reconnect loop is about to wait for its next attempt, and `reconnectStopped` when it ends without a session. Every attempt ends with exactly one of `sessionStart` and `attemptFailed`, and every session with exactly one of `sessionEnd`.

The infos carry what each milestone knows: the resolver's candidates, the local address, the RSA puzzle's level and how long it took, how many packets were sent again, the server's public key (to pin a server's identity), the nickname the server accepted, the server's `initserver` parameters without any secret, and where the client landed with how many channels and clients the welcome delivered. Durations are in milliseconds.

```ts
const client = new Client(identity, "ts.example.com", "Bot", {
  trace: {
    resolveDone: (i) => console.log(`resolved to ${i.target} in ${i.durationMs.toFixed(0)} ms`),
    handshakeDone: (i) =>
      console.log(`encrypted after ${i.durationMs.toFixed(0)} ms, ${i.resends} resends`),
    sessionStart: (i) => console.log(`joined as ${i.nickname} after ${i.durationMs.toFixed(0)} ms`),
    welcomeDone: (i) => console.log(`${i.channels} channels, ${i.clients} clients in view`),
    attemptFailed: (i) => console.log(`attempt ${i.attempt} failed while ${i.phase}:`, i.error),
    sessionEnd: (i) => console.log(`session over after ${(i.durationMs / 1000).toFixed(0)} s`),
    reconnectScheduled: (i) => console.log(`retry ${i.attempt} in ${i.delayMs} ms`),
  },
});
```

A classic file transfer has a trace of its own (`FileTransferTrace`), passed in `FileTransferDefaults` or in the options of `uploadFile`, `downloadFile`, `uploadFileData`, `downloadFileData`, and `dialFileTransfer`: `dialStart`, `dialDone`, `progress` (at most once per 64 KiB, and once more at the end with the final count), then exactly one of `done` and `failed`, which names the stage (`"dial"` or `"transfer"`). The transfer key never appears in any of it.

The rules for a hook, in both traces:

- It runs synchronously, at the moment of the milestone, and the client waits for it. Keep it quick and hand slow work to your own task.
- What it returns is ignored. A promise it returns is not awaited.
- It must not call `connect()` or `disconnect()`. To give up on an attempt, abort the signal you passed to `connect()`; to leave once connected, call `disconnect()` from a `connected` listener.
- It may read `client.status`, `client.clientID` and the like. `sessionStart` runs before `connect()` resolves and before `connected` is delivered, and `sessionEnd` before `disconnected`.
- If it throws, or the promise it returns rejects, the error is reported the way a throwing event listener's is, as an uncaught exception, and the client carries on as if nothing happened.

The object is copied when the client is made (or the transfer call starts), so changing it afterwards has no effect.

## Diagnostics

The client logs nothing unless given a `logger`. For tracing, it publishes on two [`diagnostics_channel`](https://nodejs.org/api/diagnostics_channel.html) channels, which cost nothing without a subscriber:

- `honeybbq:teamspeak:command` (`commandChannel`), a tracing channel: `start` when a command is sent, `asyncEnd` when its answer arrives, `error` when it fails.
- `honeybbq:teamspeak:incoming` (`incomingChannel`): every command the server sends.

Both carry the command's name, never its parameters, which hold password hashes and privilege keys.

## Reconnection

Off by default: a silent reconnect makes an outage look like a healthy session. An explicit `disconnect()` never reconnects, whatever the policy says.

```typescript
const client = new Client(identity, "ts.example.com", "Bot", {
  reconnect: {
    backoff: {
      initialDelayMs: 1_000,
      maxDelayMs: 60_000,
      factor: 2,
      jitter: 0.2,
    },
    // Optional: decide for yourself which failures are worth retrying.
    shouldRetry: (err, attempt) => attempt < 10,
  },
});
```

The defaults are conservative because TeamSpeak **bans an IP after roughly three rapid connects** — a retry loop without a delay bans itself, and the ban outlasts the outage it was recovering from. Recovery is also not instant even when it succeeds: the server holds the dropped session for a while and refuses a reconnect with `521 too many clones already connected` until it reaps it, so the loop keeps trying rather than giving up on the first refusal. It stops once a `connect()` of your own has connected the client, and it does not retry an address that cannot be one (`InvalidAddressError`).

Each client entry point exports its own default retry predicate:

- **`defaultClientShouldRetry`** (`@honeybbq/teamspeak/client`): stops on `AlreadyConnectedError`, `InvalidAddressError`, `RemovedError` for a kick or ban, and permanent `ServerError` codes (`ConnectFailedBanned` `3329`, `BanFlooding`, `ServerInvalidPassword`, `ChannelInvalidPassword`, `PermissionsClientInsufficient`).
- **`defaultQueryShouldRetry`** (`@honeybbq/teamspeak/query`): stops on refused `login`/`use` commands, `AlreadyConnectedError`, `QueryAuthError`, `GuestAccessError`, `SshHostKeyError`, `MissingDependencyError`, and permanent `ServerError` codes, while still retrying transient flood refusals (`524`) and network drops.

On `3329` (`ErrorCode.ConnectFailedBanned`), the server states which kind of refusal it is in `extraMessage` (`extra_msg`):

- temporary ban: `You are banned temporarily. Reason: "<reason>"\nTry again in HH:MM:SS`
- permanent ban: `You are banned permanently. Reason: "<reason>"`
- connection-flood IP block: `flood prevention, please try again later`

Rapid retries keep a flood block in place, while a temporary ban's duration is already on `RemovedError.banDurationMs` (`0` for a permanent ban). A bot that rejoins after a temporary ban and backs off for minutes on flood prevention can combine `shouldRetry` with a scheduled rejoin on `disconnected`:

```typescript
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import { Client, RemovedError, defaultClientShouldRetry } from "@honeybbq/teamspeak/client";

let rejoinTimer: ReturnType<typeof setTimeout> | undefined;

const isFloodBlock = (err: unknown): boolean =>
  err instanceof ServerError &&
  err.code === ErrorCode.ConnectFailedBanned &&
  err.extraMessage.startsWith("flood prevention");

const client = new Client(identity, "ts.example.com", "Bot", {
  reconnect: {
    // A flood block only clears once attempts stay minutes apart.
    backoff: { initialDelayMs: 5_000, maxDelayMs: 5 * 60_000, factor: 2 },
    shouldRetry: (err) => isFloodBlock(err) || defaultClientShouldRetry(err),
  },
});

client.on("disconnected", ({ error, willReconnect }) => {
  if (willReconnect) return;

  let delayMs: number | undefined;
  if (
    error instanceof RemovedError &&
    error.banDurationMs !== undefined &&
    error.banDurationMs > 0
  ) {
    // Temporary ban: rejoin after the duration the server sent (0 is permanent: never rejoin).
    delayMs = error.banDurationMs + 1_000;
  } else if (isFloodBlock(error)) {
    // A manual connect() that hit a flood block: wait minutes before trying again.
    delayMs = 5 * 60_000;
  }

  if (delayMs !== undefined) {
    clearTimeout(rejoinTimer);
    rejoinTimer = setTimeout(() => {
      void client.connect().catch(() => {});
    }, delayMs);
  }
});
```

## Custom transports

Each network seam lives on the entry point that opens that transport:

- **Voice UDP** (`@honeybbq/teamspeak/client`): `ClientOptions.socketFactory` returns a `DatagramSocket` — a `node:dgram` socket, or any object implementing its methods.
- **Classic file transfer TCP** (`@honeybbq/teamspeak/file/classic`): pass a `FileTransferDialer` to `new FileTransfer(client, { dialer })` or per transfer call (`{ dialer }`), returning a `FileTransferStream` (wrap any Node TCP or SOCKS socket with `fromNodeSocket`).
- **S3 file transfer HTTPS** (`@honeybbq/teamspeak/file/s3`): pass `{ fetch }` to `new S3Files(client, { fetch })` or per transfer call.
- **ServerQuery** (`@honeybbq/teamspeak/query`): pass `connect` on `tcpQuery(...)` (returning a `QueryStream`), `connection` on `sshQuery(...)`, `fetch` on `webQuery(...)`, or a custom `QueryTransportDescriptor`.

```typescript
import { createSocket } from "node:dgram";
import { createConnection } from "node:net";
import { Client } from "@honeybbq/teamspeak/client";
import { FileTransfer, fromNodeSocket } from "@honeybbq/teamspeak/file/classic";

const client = new Client(identity, "ts.example.com", "Bot", {
  // UDP, for the voice and command channel.
  socketFactory: (family) => createSocket(family === 6 ? "udp6" : "udp4"),
});

// TCP, dialled separately by each classic file transfer.
const files = new FileTransfer(client, {
  dialer: async (host, port) => fromNodeSocket(createConnection({ host, port })),
});
```

## Server capabilities

```typescript
const caps = client.serverCapabilities;
// {
//   version: "6.0.0-beta13.1 [Build: 1790080330]", major: 6, family: "ts6",
//   uidAlgorithm: "sha256", extensions: ["FILETIME", "STREAM_P2P"],
//   welcomeMessage: "…", …
// }
```

Read from `initserver` during the handshake, so it costs no extra round trip. The uid hash matters because TS3 hashes a client's public key with SHA-1 and TS6 with SHA-256 — a client that assumes either one computes an identifier the other server never sends (`UIDAlgorithm` and `uidAlgorithmForVersion` are exported from `@honeybbq/teamspeak`). `extensions` lists the optional protocol features the server says it supports; a TeamSpeak 3 server names none. `ServerExtension` names the ones known, as TeamSpeak 6 sends them:

```typescript
import { ServerExtension } from "@honeybbq/teamspeak";

caps.extensions.includes(ServerExtension.S3); // S3 file transfer
caps.extensions.includes(ServerExtension.StreamP2P); // screen share
```

`serverCapabilities` holds only what lasts the connection. The server's mutable properties (name, icon, banner, slots, default groups, messages) can be edited while a client is connected, so they are read from `client.view.server` (`ViewServer`), which follows edits and keeps any unparsed `virtualserver_*` keys under `client.view.server.raw`:

```typescript
client.view.server.name; // "TeamSpeak 6 Server"
client.view.server.iconID; // IconID | undefined
client.view.server.bannerImageURL; // string | undefined
client.view.server.raw["virtualserver_min_client_version"]; // string | undefined
```
