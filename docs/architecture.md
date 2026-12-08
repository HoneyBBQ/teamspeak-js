# Architecture

`@honeybbq/teamspeak` is a single published npm package with **seven orthogonal subpath exports** arranged in a **Depth-1 Star DAG** and a private `package.json` `"imports"` table for runtime-conditional I/O.

## Module dependency graph (Depth-1 Star DAG)

```text
                       @honeybbq/teamspeak (.)
                    1.0 Stable · 0 deps · 0 node:*
                 /    /       |       |       \      \
                v    v        v       v        v      v
         ./client ./query ./file/  ./file/ ./stream ./versions
          Stable   @exp   classic    s3      @exp     Stable
                           Stable   @exp
```

Every subpath depends **only** on `@honeybbq/teamspeak` (the root core) and never on any sibling subpath — not even via `import type`.

- **Zero cross-subpath imports.** `./client`, `./query`, `./file/classic`, `./file/s3`, `./stream`, and `./versions` are physically independent. Errors in `./file/s3` (`S3TransferError`, `S3UnsupportedError`) and `./file/classic` (`FileTransferError`) both extend `TeamspeakError` from root rather than inheriting across file subpaths.
- **No `./file` barrel.** Classic TCP file transfer (port 30033) and TeamSpeak 6 S3 presigned-HTTPS file transfer talk to completely separate server-side storage with incompatible directory and overwrite semantics, and carry different stability guarantees (`./file/classic` is 1.0 Stable; `./file/s3` is `@experimental`). Omitting a `./file` barrel avoids mixing stability tiers, avoids implying a shared transport base class, and leaves room for future TeamSpeak 6 file protocols alongside `src/file/classic/` and `src/file/s3/`.
- **Explicit named exports.** Every entry point lists its exports explicitly (no `export *` barrels), and API Extractor enforces `ae-forgotten-export: "error"` across all public entry points.
- **Dependency isolation.** The single runtime dependency `@noble/curves` (pure JS, zero transitive dependencies, `sideEffects: false`) is loaded only by `@honeybbq/teamspeak/client` during the UDP cryptographic handshake. `ssh2` is an optional peer dependency loaded dynamically only when `sshQuery` connects on Node.js.

## Entry points

| Import from                        | Stability                          | Runtime scope                                                          | Role                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@honeybbq/teamspeak`              | **1.0 Stable**                     | Any JS runtime (0 `node:*`, 0 `Buffer`)                                | Wire escaping, `CommandExecutor`, branded IDs, shared errors & `ErrorCode`, open enum tables (`ServerFamily`, `UIDAlgorithm`, `uidAlgorithmForVersion`, `ServerExtension`, …), event types, `ChannelTree`, `ByteSource`/`ByteSink`/`fromNodeWritable`, asset names (`iconIDOf`, `iconFileName`, `avatarFileName`), and dual-protocol commands |
| `@honeybbq/teamspeak/client`       | **1.0 Stable** (0 `@experimental`) | Node >= 22.12                                                          | Encrypted UDP voice `Client` (`address`, `remoteHost`, `view.server`), immutable `Identity`, SRV/TSDNS `Resolver`, voice-only commands (`setQueryLogin`, `getServerVariables`, `subscribeChannel`, …), voice errors, `ClientTrace`, `diagnostics_channel`, `defaultClientShouldRetry`                                                         |
| `@honeybbq/teamspeak/file/classic` | **1.0 Stable**                     | Node (default dialer) or any runtime with custom `FileTransferDialer`  | Complete classic TCP (30033) file transfer subsystem: `FileTransfer` bound handle, stateless transfer & directory functions, channel-0 avatars/icons, `FileTransferStream`/`FileTransferDialer`, `fromNodeSocket`, `FileTransferError`                                                                                                        |
| `@honeybbq/teamspeak/versions`     | **1.0 Stable**                     | Any JS runtime                                                         | Frozen official TS3/TS6 `ClientVersion` descriptors for `ClientOptions.version`                                                                                                                                                                                                                                                               |
| `@honeybbq/teamspeak/query`        | `@experimental`                    | Any JS runtime with `webQuery`; Node for default `tcpQuery`/`sshQuery` | `QueryClient` (`remoteHost`), `QueryTransportDescriptor` factories (`webQuery`, `tcpQuery`, `sshQuery`), `QueryStream`/`TcpConnector`/`SshClient`, ServerQuery-only commands (`addQueryLogin`, `listQueryLogins`, `deleteQueryLogin`), query errors, `defaultQueryShouldRetry`                                                                |
| `@honeybbq/teamspeak/file/s3`      | `@experimental`                    | Any runtime with `fetch` (0 `node:*`)                                  | Complete TeamSpeak 6 S3 presigned HTTPS file transfer subsystem: `S3Files` bound handle, control & data-plane functions, channel-0 S3 avatars/icons (`s3AvatarPath`/`s3IconPath`), `S3CommandName`/`S3NotificationName`, `S3TransferError`/`S3UnsupportedError`                                                                               |
| `@honeybbq/teamspeak/stream`       | `@experimental`                    | Any JS runtime (0 `node:*`, 0 `Buffer`)                                | TeamSpeak 6 P2P WebRTC screen-share signalling (`Streams`, `PublishedStream`, `JoinRequest`, `StreamView`, `ViewerPeer`, `StreamCommandName`/`StreamNotificationName`, stream errors)                                                                                                                                                         |

Each entry exports only its own symbols; no subpath re-exports the root core.

## Internal wire plumbing and `withVoiceResponse`

Sibling subpaths inside the package share low-level wire helpers through `src/core/internal.ts` (`parseCommand`, `encodeRequest`, `handleNotification`, `parseClient`, `parseChannel`, `buildCommandChain`, `buildLineChain`, `withVoiceResponse`). Because `"exports"` in `package.json` does not publish `src/core/internal.ts`, Node.js and bundlers reject external imports with `ERR_PACKAGE_PATH_NOT_EXPORTED`, keeping internal wire protocols free to evolve without SemVer lock-in.

Experimental protocols (`./file/s3` and `./stream`) own their own command/notification names (`S3CommandName`/`S3NotificationName`, `StreamCommandName`/`StreamNotificationName`) and response-pairing rules rather than placing them in the stable root `RESPONSES` table:

- Subpaths attach per-request voice response rules using the internal `withVoiceResponse(request, spec)` helper, which stores the `ResponseSpec` under a non-exported `Symbol` on the `CommandRequest`.
- `Client.send(request, options)` reads `getVoiceResponse(request)` **before** running `commandMiddleware` and preserves it across the middleware chain in an `AsyncLocalStorage` context keyed to `request.command`. User middleware that shallow-copies `{ ...request }` cannot accidentally drop response correlation. If no attached spec is present, `Client.send` falls back to core's stable `RESPONSES` table.

## Private cross-runtime `"imports"` maps

To keep `esbuild --platform=browser --bundle`, Vite, and Cloudflare Wrangler from failing on static `node:*` imports before tree-shaking runs, every default Node.js I/O adapter is routed through `package.json` private `"imports"` with identical TypeScript signatures on both branches:

| Private specifier | `"node"` condition                                                                                                     | `"default"` condition (Browser / Edge / Workers)                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `#web-fetch`      | `node:http` / `node:https` requester (avoids `undici`'s Fetch bad-port block on port `10080` and uses Node's CA store) | `globalThis.fetch`                                                                                      |
| `#tcp-connect`    | `node:net` TCP dialer                                                                                                  | Pure JS stub throwing a descriptive `TeamspeakError` unless `TcpOptions.connect` is supplied            |
| `#ssh-connect`    | `node:fs/promises` + `node:crypto` + dynamic `import("ssh2")`                                                          | Pure JS stub throwing a descriptive `TeamspeakError` unless a pre-connected `SshConnection` is supplied |
| `#file-dialer`    | `node:net` TCP dialer wrapped with `fromNodeSocket`                                                                    | Pure JS stub throwing a descriptive `TeamspeakError` unless a custom `FileTransferDialer` is supplied   |

## Command placement rule (protocol exclusivity)

Typed commands are placed strictly by **which protocol implements them**, never by default virtual-server RBAC permissions:

- **Root (`@honeybbq/teamspeak`)**: Commands implemented by **both** the voice protocol and ServerQuery, including instance-level administration (`listServers`, `createServer`, `getInstanceInfo`, `editInstance`, …) and API keys (`addAPIKey`, `listAPIKeys`, `deleteAPIKey`). On a voice connection these commands may return `2568` (`PermissionsClientInsufficient`) unless the account holds `b_serverinstance_*` permissions, but the protocol implements them and both clients execute them identically.
- **`@honeybbq/teamspeak/client`**: Commands implemented **only** by the voice protocol (`setQueryLogin`, `getServerVariables`, `getChannelDescription`, `subscribeChannel`, `subscribeAllChannels`, `unsubscribeChannel`, `unsubscribeAllChannels`, `muteClients`, `unmuteClients`, `verifyServerPassword`, `verifyChannelPassword`). ServerQuery does not implement them or has no voice-session state for them.
- **`@honeybbq/teamspeak/query`**: Commands implemented **only** by ServerQuery (`addQueryLogin`, `listQueryLogins`, `deleteQueryLogin`, which return error `2` "not implemented" over a voice connection).
- **`@honeybbq/teamspeak/file/classic`**, **`@honeybbq/teamspeak/file/s3`**, **`@honeybbq/teamspeak/stream`**: Commands belonging exclusively to each respective protocol subsystem.

## Source layout and `test/seam` boundary

```text
src/
├── core/              # @honeybbq/teamspeak (1.0 Stable · 0 node:* · 0 Buffer)
│   ├── command/           # Escaping, parsing, request encoding, branded IDs, stable response table
│   ├── api/               # Dual-protocol typed commands (channels, clients, groups, server, instance, moderation, credentials, avatars, icons)
│   ├── bytes.ts           # ByteSource, ByteSink, fromNodeWritable
│   ├── channel-tree.ts    # Ordered ChannelTree (1.0 Stable)
│   ├── notifications.ts   # Wire notifications -> typed events
│   ├── events.ts          # Shared event payload types
│   ├── middleware.ts      # CommandMiddleware and LineMiddleware chains
│   ├── reconnect.ts       # BackoffPolicy, ReconnectOptions, backoffDelay
│   ├── errors.ts          # TeamspeakError, ServerError, shared errors, floodWaitMs
│   ├── internal.ts        # Package-private plumbing (blocked by package.json "exports")
│   └── *-name.ts          # Stable command, notification, permission and property tables
├── client/            # @honeybbq/teamspeak/client (1.0 Stable · 0 @experimental)
│   ├── client.ts          # Voice Client: lifecycle, address/remoteHost, events, commands, voice
│   ├── view.ts            # Live ServerView + typed ViewServer (with raw escape hatch)
│   ├── commands.ts        # Voice command tracker & notification correlation
│   ├── events.ts          # EventMiddleware chain
│   ├── handshake.ts       # clientinitiv -> clientinit command sequence
│   ├── capabilities.ts    # ServerCapabilities (family, version, uidAlgorithm, extensions)
│   ├── reconnect.ts       # defaultClientShouldRetry
│   ├── connection-info.ts # Answering server connection-info requests
│   ├── trace.ts           # ConnectPhase and ClientTrace hooks
│   ├── diagnostics.ts     # node:diagnostics_channel channels
│   ├── api/voice.ts       # Voice-only commands (including setQueryLogin)
│   ├── crypto/            # ECDH, EAX encryption, sealed Identity
│   ├── handshake/         # Crypto handshake and license verification
│   ├── transport/         # UDP packets, acks, generation windows, QuickLZ, traffic counters
│   └── discovery/         # SRV / TSDNS / direct address resolution
├── query/             # @honeybbq/teamspeak/query (@experimental)
│   ├── client.ts          # QueryClient (remoteHost, events, reconnect, use/login/logout)
│   ├── transport.ts       # QueryTransport & QueryTransportDescriptor contracts
│   ├── tcp.ts             # tcpQuery descriptor & connectTcp (via #tcp-connect)
│   ├── ssh.ts             # sshQuery descriptor, connectSsh, knownhosts.ts (via #ssh-connect)
│   ├── web.ts             # webQuery descriptor & WebQueryTransport (via #web-fetch)
│   ├── credentials.ts     # ServerQuery-only querylogin* commands
│   ├── reconnect.ts       # defaultQueryShouldRetry
│   ├── stream.ts          # Runtime-neutral QueryStream & StreamTransport
│   └── lines.ts           # Byte stream -> ServerQuery line framing
├── file/
│   ├── classic/       # @honeybbq/teamspeak/file/classic (1.0 Stable)
│   │   ├── commands.ts    # ft* directory, info, negotiation, classic avatar/icon paths
│   │   ├── transfer.ts    # Web Streams TCP 30033 data plane (via #file-dialer)
│   │   ├── high-level.ts  # FileTransfer<C> handle, uploadFile, downloadFile, avatars/icons
│   │   ├── node-socket.ts # Zero-node:* structural fromNodeSocket adapter
│   │   ├── ids.ts         # ClientFileTransferID, ServerFileTransferID, info types
│   │   └── errors.ts      # FileTransferError extends TeamspeakError
│   └── s3/            # @honeybbq/teamspeak/file/s3 (@experimental · 0 node:*)
│       ├── s3.ts          # Presigned HTTPS control & data plane + SSRF egress guard
│       ├── handle.ts      # S3Files<C> bound handle
│       ├── avatars.ts     # s3AvatarPath, s3IconPath, channel-0 S3 avatars/icons (pure JS MD5)
│       ├── protocol.ts    # S3CommandName, S3NotificationName, withVoiceResponse specs
│       └── errors.ts      # S3TransferError & S3UnsupportedError extend TeamspeakError
├── stream/            # @honeybbq/teamspeak/stream (@experimental · 0 node:* · 0 Buffer)
│   ├── streams.ts         # Streams discovery, publish, watch
│   ├── published.ts       # PublishedStream and JoinRequest
│   ├── peer.ts            # Peer, StreamView, ViewerPeer
│   └── wire.ts            # StreamCommandName, StreamNotificationName, TextEncoder framing
└── versions/          # @honeybbq/teamspeak/versions (1.0 Stable · frozen data)
examples/
├── connect.ts          # Minimal connection example
├── voice-echo.ts       # Sending back every voice frame heard in the channel
├── stream-watch.ts     # Watching a TeamSpeak 6 screen share from Node, with werift
├── flood-control.ts    # Line middleware recipes: pacing and resending
├── query-keepalive.ts  # Keeping a ServerQuery session open
└── query-events.ts     # Registering for ServerQuery events
```

The published package's `"files"` field is a strict whitelist (`["dist", "THIRD_PARTY_NOTICES.md"]`) — raw sources, tests, and fixtures are never published. Cross-runtime bundling checks, live TS3/TS6 Docker integration tests, and heavy test-only peers (`werift`) are isolated in the private non-imported workspace verification package `test/seam`, keeping `src/` unit tests strictly self-contained.

`@honeybbq/teamspeak-client` and `@honeybbq/teamspeak-core` are deprecated and get no further releases. Coming from 0.x or an earlier 1.0 beta? See [Migrating to 1.0](migrating-to-1.0.md).
