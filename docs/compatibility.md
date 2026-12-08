# Compatibility

The package follows semver from 1.0. A few sets are open by nature and may
gain members in a minor release: the events (`EventMap`, `ServerEventName`),
`ClientStatus`, `ServerFamily`, `UIDAlgorithm`, `ErrorCode`, `Reason` and the
enumeration tables. Write a `switch` over any of them with a default case. A
field the server sends as a number that one of those tables names — a codec, a
text message's target mode, a group type — is a plain `number`, since a server
may send a value newer than the table.

`DatagramSocket` describes the part of a socket the client uses; should a
later release use more, the new members will be optional.

## Supported environments

| Environment | Supported                                                                      |
| ----------- | ------------------------------------------------------------------------------ |
| Node.js     | The active and maintenance LTS releases, from 22.12; CI tests 22.12, 24 and 26 |
| TypeScript  | 5.2 and newer, for the published types                                         |
| Modules     | ESM only                                                                       |

When a Node.js release reaches end of life, a minor release may raise
`engines.node` past it; that is not a breaking change. The published types use
`Disposable`, so the `lib` option must include `esnext.disposable` (or `es2026`
or `esnext`), and the subpath exports need `moduleResolution` set to `node16`,
`nodenext` or `bundler`. CI type-checks a consumer of the packed package with
TypeScript 5.2. Raising that minimum follows TypeScript's own support window,
happens in a minor release, and comes with a changelog note.

## Differences from the Go SDK

The [Go SDK](https://github.com/honeybbq/teamspeak-go) makes the same calls
with the same semantics, apart from what the languages make differ:

- Backoff fields: JavaScript takes `undefined` as "the default" and `0` as 0.
  Go cannot tell an unset field from 0, so there a zero field takes the default
  and a negative jitter disables it.
- A listener that throws: here the exception is rethrown from a microtask, an
  uncaught exception as an EventEmitter listener's would be, and the other
  listeners still get the event. Go recovers a panicking handler, logs it at
  Error, and keeps delivering.
- Durations are milliseconds with an `Ms` suffix here, `time.Duration` in Go;
  `listClients`' `uid` flag (on by default) is Go's `OmitUID`.
- `disconnect()` resolves after its `disconnected` has been delivered, which is
  safe here: a listener that awaits it yields to the delivery loop. Go's
  `Disconnect` returns once the event is queued and guarantees the order
  instead, the old session's `disconnected` before the new session's
  `connected`, since a Go handler that blocks on its own delivery would
  deadlock.
- `ServerFamily`: an unknown server family is `"unknown"` (`ServerFamily.Unknown`)
  here and `""` (`ServerFamilyUnknown`, Go's zero string) in Go.
- `setQueryLogin` resolves to the generated password `string` here, where Go's
  `SetQueryLogin` returns a `QueryLoginSecret` struct whose `String` method
  redacts the password.
- `removeAvatar` (like `removeIcon`) is in the root entry `@honeybbq/teamspeak`
  so both `Client` and `QueryClient` can call it, while `uploadAvatar`,
  `downloadAvatar`, `uploadIcon` and `downloadIcon` are in
  `@honeybbq/teamspeak/client` (in Go, `Commands.RemoveAvatar` is on `Commands`
  and the transfer helpers are on `client.Client`).
- `connected`: on the voice `Client`, both deliver it once `connect()` has
  succeeded; a listener added right after `connect()` resolves still hears it
  here, whereas on `QueryClient` (which awaits `connected` inside `connect()`)
  and in Go (where the event goroutine may run first) register the listener
  before `connect()` / `Connect`.
- Streams: a `signal` and `timeoutMs` where Go has a `context.Context`;
  `dispose()`, which reports to the `error` event, where Go has `Close(ctx)`,
  which returns what failed; one `watch` that takes the id or the `StreamInfo`
  where Go has `Watch(ctx, id, opts)` and `WatchOptions.ClientID`; and string
  unions where Go has numeric `Source` and `Accessibility` types.
- A listener for a server event on a `QueryClient` over WebQuery throws a
  `TypeError`; Go's `On…` methods are inert there and log one warning.
- S3 file transfer: a `fetch` where Go takes an `*http.Client`. Go's
  `UploadS3File` takes bytes, and a stream goes through its three steps;
  `uploadS3File` here also takes a `Blob` or a `Readable` of a declared size,
  `uploadS3FileData` returns `S3UploadResult` (`{ etag }`), and
  `completeS3FileUpload` takes `CompleteS3UploadOptions`. `downloadS3File` holds
  at most 256 MiB by default, as `downloadFile` does; Go holds 64 MiB, as its
  `DownloadFile` does. `deleteS3File` takes one path or several, where Go has
  `DeleteS3File` and `DeleteS3Files`; deleting an S3 icon is `removeS3Icon`
  (`RemoveS3Icon` in Go); `s3AvatarPath` and `s3IconPath` build channel-0 S3
  object paths for use with the low-level S3 functions.
