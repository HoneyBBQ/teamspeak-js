<p align="center">
  <a href="https://honeybbq.github.io/teamspeak-js/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/HoneyBBQ/teamspeak-js/main/docs/assets/banner-dark.svg">
      <img alt="teamspeak-js" src="https://raw.githubusercontent.com/HoneyBBQ/teamspeak-js/main/docs/assets/banner-light.svg" width="460">
    </picture>
  </a>
</p>

<p align="center">
  <strong>A complete TeamSpeak client in pure TypeScript: voice, ServerQuery, file transfers and screen share.</strong><br>
  For TeamSpeak 3 and 6 servers. No native addons, no proprietary SDK.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@honeybbq/teamspeak"><img alt="npm version" src="https://img.shields.io/npm/v/@honeybbq/teamspeak"></a>
  <a href="https://github.com/HoneyBBQ/teamspeak-js/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/HoneyBBQ/teamspeak-js/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://codecov.io/gh/HoneyBBQ/teamspeak-js"><img alt="codecov" src="https://codecov.io/gh/HoneyBBQ/teamspeak-js/branch/main/graph/badge.svg"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/HoneyBBQ/teamspeak-js"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/HoneyBBQ/teamspeak-js/badge"></a>
  <a href="https://github.com/HoneyBBQ/teamspeak-js/blob/main/package.json"><img alt="Node.js version" src="https://img.shields.io/node/v/@honeybbq/teamspeak"></a>
  <a href="https://github.com/HoneyBBQ/teamspeak-js/blob/main/LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>
</p>

<p align="center">
  <a href="https://honeybbq.github.io/teamspeak-js/">Docs</a> ·
  <a href="https://honeybbq.github.io/teamspeak-js/docs/guide/">Guide</a> ·
  <a href="https://github.com/HoneyBBQ/teamspeak-js/blob/main/CHANGELOG.md">Changelog</a> ·
  <a href="https://honeybbq.github.io/teamspeak-js/docs/migrating-to-1-0/">Migrating to 1.0</a>
</p>

## Why this library

- **Voice, both ways.** Send and receive Opus voice (codecs 4 and 5), whisper to clients, channels or groups, and get each frame with its speaker and sequence number for your own jitter buffer. The whole voice protocol is here: ECDH key exchange, the RSA puzzle and EAX-encrypted transport, in TypeScript with no native addons.
- **ServerQuery.** The same typed commands run over raw TCP (`tcpQuery`), SSH with host-key verification (`sshQuery`), or HTTP/HTTPS WebQuery (`webQuery`), so an administration script, a serverless/edge function, and a voice bot share one vocabulary.
- **Classic and S3 file transfers.** Separate orthogonal subpaths for classic TCP port 30033 file transfers (`@honeybbq/teamspeak/file/classic`) and TeamSpeak 6 presigned-HTTPS S3 bucket storage (`@honeybbq/teamspeak/file/s3`), each with Web Streams (`ByteSource`/`ByteSink`), channel-0 avatars and icons, and bound session handles (`FileTransfer`, `S3Files`) alongside stateless functions.
- **TeamSpeak 6 screen share.** Find, publish and watch the streams of a TeamSpeak 6 server, interoperable with the TeamSpeak 6 client. SDP and ICE are plain strings for any WebRTC stack: a browser, Electron, or werift in Node.
- **Typed commands, events and live view.** Every command the voice protocol answers is a typed function, notifications arrive as typed events with pluggable middleware, and `client.view` maintains a live `ChannelTree`, roster, and typed `ViewServer` (`client.view.server`).
- **Built for long-running bots.** Opt-in reconnection (`defaultClientShouldRetry` / `defaultQueryShouldRetry`) tuned for TeamSpeak's antiflood ban, and a `lineMiddleware` seam for pacing commands, with recipes for a token bucket, resending a refused command and keeping a query session open.
- **Multi-runtime by design.** A single npm package with seven orthogonal subpath exports in a Depth-1 Star DAG (zero cross-imports among subpaths) and zero `node:*` or `Buffer` usage in core, `webQuery`, S3 data plane, stream signalling, and versions.

## Install

```bash
npm install @honeybbq/teamspeak
```

1.0 is in beta and published under the `latest` and `beta` tags; Node.js 22.12 or newer is required for the UDP voice client and default TCP/SSH transports. For SSH ServerQuery (`sshQuery`), also install the optional peer dependency `ssh2`. Upgrading from 0.x or an earlier 1.0 beta? See [Migrating to 1.0](https://honeybbq.github.io/teamspeak-js/docs/migrating-to-1-0/).

## Entry points

`@honeybbq/teamspeak` exposes **seven orthogonal subpath exports** in a Depth-1 Star DAG: the root entry has zero external dependencies, and the six subpaths depend only on root (zero cross-imports between subpaths). Each entry exports only its own symbols, and **there is deliberately no `./file` barrel** so stable classic TCP file transfers and `@experimental` TS6 S3 transfers stay decoupled and never mix stability tiers.

| Import                             | Stability                          | Runtime support                                                           | What it exports                                                                                                                                                                                                                                                                                                                               | Docs                                                                                        |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `@honeybbq/teamspeak`              | **1.0 Stable**                     | Any JS runtime (0 `node:*`, 0 `Buffer`)                                   | Wire escaping, `CommandExecutor`, branded IDs, shared errors & `ErrorCode`, open enum tables (`ServerFamily`, `UIDAlgorithm`, `uidAlgorithmForVersion`, `ServerExtension`, …), event types, `ChannelTree`, `ByteSource`/`ByteSink`/`fromNodeWritable`, asset names (`iconIDOf`, `iconFileName`, `avatarFileName`), and dual-protocol commands | [Design](https://honeybbq.github.io/teamspeak-js/docs/design/)                              |
| `@honeybbq/teamspeak/client`       | **1.0 Stable** (0 `@experimental`) | Node >= 22.12                                                             | Encrypted UDP voice `Client` (`address`, `remoteHost`, `view.server`), immutable `Identity`, SRV/TSDNS `Resolver`, voice-only commands (`setQueryLogin`, `getServerVariables`, `subscribeChannel`, …), voice errors, `ClientTrace`, `diagnostics_channel`, `defaultClientShouldRetry`                                                         | [Guide](https://honeybbq.github.io/teamspeak-js/docs/guide/)                                |
| `@honeybbq/teamspeak/file/classic` | **1.0 Stable**                     | Node (default TCP dialer) or any runtime with custom `FileTransferDialer` | Classic TCP (30033) file transfers: `FileTransfer` handle, `uploadFile`, `downloadFile`, `uploadFileData`, `downloadFileData`, `dialFileTransfer`, directory commands, `uploadAvatar`/`uploadIcon`/`downloadAvatar`/`downloadIcon`/`removeAvatar`/`removeIcon`, `fromNodeSocket`, `FileTransferError`                                         | [Guide](https://honeybbq.github.io/teamspeak-js/docs/guide/#file-transfers)                 |
| `@honeybbq/teamspeak/versions`     | **1.0 Stable**                     | Any JS runtime (frozen data)                                              | Signed official TS3/TS6 `ClientVersion` descriptors for `ClientOptions.version`                                                                                                                                                                                                                                                               | [Configuration](https://honeybbq.github.io/teamspeak-js/docs/configuration/#client-version) |
| `@honeybbq/teamspeak/query`        | `@experimental`                    | Any JS runtime with `webQuery`; Node for default `tcpQuery` / `sshQuery`  | `QueryClient` (`remoteHost`), `webQuery`/`tcpQuery`/`sshQuery` descriptors, `QueryStream`/`TcpConnector`/`SshClient`, ServerQuery-only commands (`addQueryLogin`, `listQueryLogins`, `deleteQueryLogin`), query errors, `defaultQueryShouldRetry`                                                                                             | [ServerQuery](https://honeybbq.github.io/teamspeak-js/docs/serverquery/)                    |
| `@honeybbq/teamspeak/file/s3`      | `@experimental`                    | Any runtime with `fetch` (0 `node:*`)                                     | TS6 S3 presigned HTTPS file transfers: `S3Files` handle, `uploadS3File`, `downloadS3File`, `uploadS3FileData`, `downloadS3FileData`, `listS3Files`/`deleteS3File`/`renameS3File`/`renameS3Files`, `uploadS3Avatar`/`uploadS3Icon`, `s3AvatarPath`/`s3IconPath`, `S3CommandName`/`S3NotificationName`, `S3TransferError`/`S3UnsupportedError`  | [Guide](https://honeybbq.github.io/teamspeak-js/docs/guide/#s3-file-transfer)               |
| `@honeybbq/teamspeak/stream`       | `@experimental`                    | Any JS runtime (0 `node:*`, 0 `Buffer`)                                   | TeamSpeak 6 P2P WebRTC screen-share signalling (`Streams`, `PublishedStream`, `JoinRequest`, `StreamView`, `ViewerPeer`, `StreamCommandName`/`StreamNotificationName`, stream errors); WebRTC-stack agnostic                                                                                                                                  | [Streams](https://honeybbq.github.io/teamspeak-js/docs/streams/)                            |

## Quick start

### Voice client

```typescript
import {
  Client,
  defaultClientShouldRetry,
  generateIdentity,
  setQueryLogin,
} from "@honeybbq/teamspeak/client";

const identity = await generateIdentity(8);
const client = new Client(identity, "ts.example.com", "TSBot", {
  serverPassword: process.env.TEAMSPEAK_SERVER_PASSWORD,
  defaultChannel: "Lobby",
  reconnect: { shouldRetry: defaultClientShouldRetry },
});

client.on("connected", ({ reconnected }) => {
  console.log(
    reconnected ? "Reconnected" : "Connected",
    `addr=${client.address} peer=${client.remoteHost}`,
  );
});
client.on("textMessage", (msg) => console.log(`[${msg.invokerName}]: ${msg.message}`));
client.on("disconnected", ({ error, willReconnect }) => {
  console.log("Disconnected:", error?.message ?? "clean", willReconnect ? "(reconnecting)" : "");
});

await client.connect({ signal: AbortSignal.timeout(15_000) });
await client.view.whenReady();

// Typed virtual-server metadata (with `client.view.server.raw` for unparsed wire fields)
console.log(client.view.server.name, client.view.server.iconID);

// Voice-only command exported from `@honeybbq/teamspeak/client`
const queryPassword = await setQueryLogin(client, "bot-query");
console.log("Created query login password length:", queryPassword.length);

process.on("SIGINT", () => void client.disconnect());
```

### ServerQuery (`webQuery`, `tcpQuery`, `sshQuery`)

```typescript
import { asClientDBID, listChannels } from "@honeybbq/teamspeak";
import {
  QueryClient,
  addQueryLogin,
  defaultQueryShouldRetry,
  deleteQueryLogin,
  listQueryLogins,
  sshQuery,
  tcpQuery,
  webQuery,
} from "@honeybbq/teamspeak/query";

// Works in Node.js, Browsers (via same-origin proxy), Edge/Workers, Deno, and Bun
const web = new QueryClient({
  transport: webQuery({
    url: "https://ts.example.com:10443",
    apiKey: process.env.TEAMSPEAK_API_KEY!,
  }),
  server: { id: 1 },
  reconnect: { shouldRetry: defaultQueryShouldRetry },
});

// Raw TCP (TS3 port 10011) or SSH (TS3/TS6 port 10022, requires optional `ssh2`)
const tcp = new QueryClient({
  transport: tcpQuery({
    host: "ts.example.com",
    login: { name: "serveradmin", password: process.env.QUERY_PASSWORD! },
  }),
  server: { id: 1 },
});
const ssh = new QueryClient({
  transport: sshQuery({
    host: "ts.example.com",
    username: "serveradmin",
    password: process.env.QUERY_PASSWORD!,
    knownHosts: "/etc/ssh/ssh_known_hosts",
  }),
  server: { id: 1 },
});

await web.connect();
console.log("Channels:", (await listChannels(web)).length);

// ServerQuery-only credential commands live in `@honeybbq/teamspeak/query`
const created = await addQueryLogin(web, "automation");
const logins = await listQueryLogins(web);
await deleteQueryLogin(web, asClientDBID(created.databaseID));

await web.disconnect();
```

### Classic file transfer (TCP port 30033)

```typescript
import { createWriteStream } from "node:fs";
import { createConnection } from "node:net";
import { asChannelID, fromNodeWritable } from "@honeybbq/teamspeak";
import {
  FileTransfer,
  downloadFile,
  fromNodeSocket,
  uploadAvatar,
  uploadFile,
  uploadIcon,
} from "@honeybbq/teamspeak/file/classic";

// Stateless helpers accept any `FileClient` (voice `Client` or TCP/SSH `QueryClient`)
await uploadFile(client, asChannelID(1), "/notes.txt", new TextEncoder().encode("hello"));
const bytes = await downloadFile(client, asChannelID(1), "/notes.txt");

// Stream directly into a Node `Writable` (or any Web `WritableStream<Uint8Array>`)
const out = createWriteStream("notes.txt");
await downloadFile(client, asChannelID(1), "/notes.txt", { dest: fromNodeWritable(out) });

// Bind defaults (custom dialer/proxy, host, idleTimeoutMs, maxSize) once at startup
const ft = new FileTransfer(client, {
  dialer: async (host, port) => fromNodeSocket(createConnection({ host, port })),
});
const avatarHash = await uploadAvatar(client, avatarPng);
const iconID = await uploadIcon(client, iconPng);
await ft.upload(asChannelID(1), "/report.bin", bytes, { overwrite: true });
```

### TeamSpeak 6 S3 file transfer (`@experimental`)

```typescript
import { ServerExtension, asChannelID } from "@honeybbq/teamspeak";
import {
  S3Files,
  downloadS3File,
  s3AvatarPath,
  s3IconPath,
  uploadS3Avatar,
  uploadS3File,
  uploadS3Icon,
} from "@honeybbq/teamspeak/file/s3";

if (client.serverCapabilities.extensions.includes(ServerExtension.S3)) {
  // Bind egress `fetch`, `allowInsecureHttp`, and `maxSize` once via `S3Files`
  const s3 = new S3Files(client);
  await uploadS3File(client, asChannelID(1), "/docs/notes.txt", new TextEncoder().encode("hello"));
  const data = await downloadS3File(client, asChannelID(1), "/docs/notes.txt");

  const avatarMd5 = await uploadS3Avatar(client, avatarPng);
  const iconID = await uploadS3Icon(client, iconPng);
  console.log(avatarMd5, s3AvatarPath(client.uid), s3IconPath(iconID), data.byteLength);
  await s3.list(asChannelID(1));
}
```

## Documentation

The full documentation and API reference is at [honeybbq.github.io/teamspeak-js](https://honeybbq.github.io/teamspeak-js/). The pages below are the long-form guides.

- [Guide](https://honeybbq.github.io/teamspeak-js/docs/guide/): connecting, events, `client.view` (`ViewServer` & `ChannelTree`), sending and receiving voice, commands, classic & S3 file transfers, and identities.
- [Configuration](https://honeybbq.github.io/teamspeak-js/docs/configuration/): `ClientOptions`, `QueryClientOptions`, `FileTransferDefaults`, `S3Defaults`, client versions, tracing, diagnostics, reconnection, custom transports and server capabilities.
- [Streams](https://honeybbq.github.io/teamspeak-js/docs/streams/): watching and publishing TeamSpeak 6 screen shares, running WebRTC in Node and Electron, and interop with the TeamSpeak 6 client.
- [ServerQuery](https://honeybbq.github.io/teamspeak-js/docs/serverquery/): `QueryClient`, `webQuery`/`tcpQuery`/`sshQuery`, Browser/Edge usage, and SSH host-key policy.
- [Flood control](https://honeybbq.github.io/teamspeak-js/docs/flood-control/): what the server counts, what each command costs, and line middleware recipes for pacing, resending and keeping a query session open.
- [Design](https://honeybbq.github.io/teamspeak-js/docs/design/): narrow ports, bound handles vs free functions, `ViewServer`, errors, ids, absent values, events, stability, and explicit non-goals.
- [Compatibility](https://honeybbq.github.io/teamspeak-js/docs/compatibility/): stability matrix, Node vs Browser/Edge/Workers/Deno/Bun runtime support, and differences from the Go SDK.
- [Architecture](https://honeybbq.github.io/teamspeak-js/docs/architecture/): Depth-1 Star DAG, private `imports` maps, response correlation, command placement rules, and source layout.
- [Examples](https://github.com/HoneyBBQ/teamspeak-js/tree/main/examples): connecting, a voice echo bot, watching a screen share from Node, pacing commands, and ServerQuery events and keepalive.
- [Migrating to 1.0](https://honeybbq.github.io/teamspeak-js/docs/migrating-to-1-0/), [voice protocol responses](https://honeybbq.github.io/teamspeak-js/docs/measurements/voice-protocol-responses/) and [ServerQuery responses](https://honeybbq.github.io/teamspeak-js/docs/measurements/serverquery-responses/): reference material.

## Compatibility

| Target                                | Supported                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TeamSpeak 3                           | Voice protocol, classic TCP file transfer, and ServerQuery (raw TCP, SSH, HTTP/HTTPS WebQuery)                                                                                                                                                                                                                                                                                 |
| TeamSpeak 6                           | Voice protocol, classic & S3 file transfer, ServerQuery (SSH & HTTP/HTTPS WebQuery, including guest), and P2P screen-share signalling                                                                                                                                                                                                                                          |
| Node.js                               | 22.12 and newer (CI tests 22.12, 24 and 26); required for `@honeybbq/teamspeak/client` and default TCP/SSH/file sockets                                                                                                                                                                                                                                                        |
| Browser / Edge / Workers / Deno / Bun | `@honeybbq/teamspeak`, `@honeybbq/teamspeak/versions`, `@honeybbq/teamspeak/stream`, `@honeybbq/teamspeak/query` (`webQuery`, or custom `TcpConnector`/`SshConnection`), `@honeybbq/teamspeak/file/classic` (control commands or custom `FileTransferDialer`), and `@honeybbq/teamspeak/file/s3` data plane (`uploadS3FileData`/`downloadS3FileData` with backend-signed URLs) |
| TypeScript / Modules                  | TypeScript 5.2+ (`exactOptionalPropertyTypes` and `Disposable` compatible); ESM only                                                                                                                                                                                                                                                                                           |

Details in [the compatibility page](https://honeybbq.github.io/teamspeak-js/docs/compatibility/).

## Related

- **[teamspeak-go](https://github.com/honeybbq/teamspeak-go)** — The original Go implementation this library is ported from

## Acknowledgments

Our understanding of the voice protocol was first informed by [TSLib](https://github.com/Splamy/TS3AudioBot), part of [TS3AudioBot](https://github.com/Splamy/TS3AudioBot) by Splamy. Huge thanks to the TS3AudioBot project and its contributors.

The error code names and descriptions, the permission names and descriptions, and the table of client versions with their signatures draw on [tsdeclarations](https://github.com/ReSpeak/tsdeclarations) by [ReSpeak](https://github.com/ReSpeak), used under the MIT licence; see [THIRD_PARTY_NOTICES.md](https://github.com/HoneyBBQ/teamspeak-js/blob/main/THIRD_PARTY_NOTICES.md). Thanks to ReSpeak for documenting the protocol in the open.

## Contributing

See [CONTRIBUTING.md](https://github.com/HoneyBBQ/teamspeak-js/blob/main/.github/CONTRIBUTING.md) for setup, checks and the integration suite.

## License

[MIT](https://github.com/HoneyBBQ/teamspeak-js/blob/main/LICENSE)

---

<sub>TeamSpeak is a registered trademark of [TeamSpeak Systems, Inc.](https://teamspeak.com/). This project is not affiliated with, endorsed by, or associated with TeamSpeak Systems, Inc. in any way.</sub>

<sub>This library is an **independent implementation** built from public documentation, open-source implementations, observation of network traffic, and independent research. It contains no TeamSpeak proprietary code, headers, libraries, or binaries.</sub>

<sub>The project implements the client side only and does not implement a TeamSpeak server.</sub>
