# ServerQuery

The `@experimental` subpath `@honeybbq/teamspeak/query` administers a server the way the voice protocol cannot: the same typed commands the core exports, plus the ServerQuery-only login commands (`addQueryLogin`, `listQueryLogins`, `deleteQueryLogin`), over the three transports a ServerQuery speaks.

| Factory         | Port                            | Server           | Auth                                    | Notifications | Runtime                                                            |
| --------------- | ------------------------------- | ---------------- | --------------------------------------- | ------------- | ------------------------------------------------------------------ |
| `tcpQuery(...)` | `10011`                         | TeamSpeak 3 only | `login: { name, password }`             | yes           | Node.js (or custom `connect: TcpConnector`)                        |
| `sshQuery(...)` | `10022`                         | both             | SSH credentials, or `guest: true` (TS6) | yes           | Node.js with `ssh2` (or pre-connected `connection: SshConnection`) |
| `webQuery(...)` | `10080` (HTTP), `10443` (HTTPS) | both             | `apiKey`, or `guest: true` (TS6)        | **no**        | Any JS runtime (Node, Edge, Workers, Deno, Bun, Browser via proxy) |

TeamSpeak 3 (3.12 and later for WebQuery, 3.3 and later for SSH) serves SSH and WebQuery as well as raw TCP, but only the raw port is on until `query_protocols` lists the others; the official Docker image takes it as `TS3SERVER_QUERY_PROTOCOLS=raw,ssh,http`. TeamSpeak 6 has no raw port. Its WebQuery and SSH also take a guest, from beta13 on, with the Guest Server Query group's permissions: `guest: true` in place of the api key, or of the SSH username and password. Leaving the api key out is an error, never a guest. TeamSpeak 3 has no guest, and a TeamSpeak 6 started with `--query-http-allow-guest=0` or `--query-ssh-allow-guest=0` refuses one.

## Connecting with transport descriptors

`QueryClient` takes a `transport: QueryTransportDescriptor` built with `tcpQuery`, `sshQuery`, `webQuery`, or your own descriptor:

```typescript
import { listChannels } from "@honeybbq/teamspeak";
import {
  QueryClient,
  QueryEventName,
  defaultQueryShouldRetry,
  tcpQuery,
} from "@honeybbq/teamspeak/query";

const client = new QueryClient({
  transport: tcpQuery({
    host: "ts.example.com", // port 10011 by default
    login: { name: "serveradmin", password: process.env.QUERY_PASSWORD! },
  }),
  server: { id: 1 },
  nickname: "bot",
  events: { categories: ["textserver", "textprivate"] },
  reconnect: {
    backoff: { initialDelayMs: 1_000 },
    shouldRetry: defaultQueryShouldRetry,
  },
});

client.on(QueryEventName.TextMessage, (message) =>
  console.log(message.invokerName, message.message),
);
client.on("textMessage", (message) => console.log(message.invokerName, message.message)); // the same

await client.connect();

for (const channel of await listChannels(client)) console.log(channel.name);

await client.disconnect();
```

`QueryTransportDescriptor` decouples `QueryClient` from concrete Node.js transports:

- `open({ signal? })`: opens a fresh `QueryTransport` on every connect and reconnect attempt.
- `supportsNotifications`: checked synchronously at `new QueryClient(...)` construction (`webQuery` sets `false`; `tcpQuery` and `sshQuery` set `true`), so passing `events` on WebQuery throws a `TypeError` immediately.
- `remoteHost`: bare peer host (without port or IPv6 brackets), exposed as `client.remoteHost` while connected (`undefined` when disconnected or over `webQuery`). Because `QueryClient` satisfies `FileClient`, TCP and SSH query clients work directly with `@honeybbq/teamspeak/file/classic` (`uploadFile`, `downloadFile`, `FileTransfer`) without passing `{ host }` manually.
- `onSessionOpen?(client, signal)`: optional post-open session hook run before `use` (`tcpQuery` uses this to replay `login` on reconnect).

## WebQuery (Node, Edge, Workers, Deno, Bun, and Browsers)

`webQuery` speaks `http:` or `https:` according to `url`:

```typescript
import { listClients } from "@honeybbq/teamspeak";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";

const query = new QueryClient({
  transport: webQuery({
    url: "https://ts.example.com:10443",
    apiKey: process.env.TEAMSPEAK_API_KEY!,
  }),
  server: { id: 1 },
});

await query.connect();
console.log(await listClients(query));
await query.disconnect();
```

Thanks to private conditional `"imports"` (`#web-fetch`):

- **On Node.js**, `webQuery` defaults to a requester over `node:http` / `node:https` rather than `globalThis.fetch` (`undici`), because Fetch treats TeamSpeak's default WebQuery port `10080` as a blocked bad port. Over HTTPS, it verifies certificates against Node's trust store and never skips verification; trust a private or self-signed CA with `NODE_EXTRA_CA_CERTS=ca.pem` or a custom `fetch` option.
- **In Edge, Cloudflare Workers, Deno, Bun, and Browsers**, `#web-fetch` resolves to `globalThis.fetch` with zero `node:*` or `Buffer` imports, so `QueryClient` + `webQuery` bundles cleanly with `esbuild --platform=browser`, Vite, and Wrangler. Note that direct cross-origin requests from a browser remain subject to the TeamSpeak server's CORS headers, so browser deployments should point `url` at a same-origin reverse proxy.

To supply a custom Node HTTPS `fetch` for a private CA:

```typescript
import { readFileSync } from "node:fs";
import { Agent, request } from "node:https";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";

const agent = new Agent({ ca: readFileSync("ca.pem") });
const trusting = ((url: string, init: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const req = request(
      url,
      { method: init.method, headers: init.headers as never, agent },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })),
        );
      },
    );
    req.on("error", reject);
    req.end(init.body as string);
  })) as typeof fetch;

const query = new QueryClient({
  transport: webQuery({
    url: "https://ts.example.com:10443",
    apiKey,
    fetch: trusting,
  }),
});
```

Only raw TCP and SSH carry notifications: the server pushes them down the same connection. WebQuery has no session to push to and refuses to register, so the client never tries, and constructing with `events` or attaching a server-event listener there throws a `TypeError` rather than sitting silent. `connected` and `disconnected` work on every transport, since they come from the client itself.

## ServerQuery-only credential commands

ServerQuery login management commands (`queryloginadd`, `queryloginlist`, `querylogindel`) are implemented only by ServerQuery (a voice connection returns error `2` "not implemented") and are exported from `@honeybbq/teamspeak/query`:

```typescript
import { addQueryLogin, deleteQueryLogin, listQueryLogins } from "@honeybbq/teamspeak/query";

const created = await addQueryLogin(client, "ci-bot");
const logins = await listQueryLogins(client, { pattern: "ci-%" });
await deleteQueryLogin(client, created.databaseID);
```

Voice clients set their own query login via `setQueryLogin` in `@honeybbq/teamspeak/client`. API keys (`addAPIKey`, `listAPIKeys`, `deleteAPIKey`) work on both protocols and remain in `@honeybbq/teamspeak`.

## Custom transports and seams

Every built-in descriptor exposes a runtime-neutral seam into its underlying connection:

- `tcpQuery({ host, connect })`: `connect` is a `TcpConnector` `(host, port) => QueryStream | Promise<QueryStream>` returning the minimal runtime-neutral `QueryStream` interface (no `node:stream` types in declarations), so you can wrap a TLS terminator, SOCKS proxy, or custom stream.
- `sshQuery({ host, connection })`: accepts a pre-connected `SshClient` or a factory `() => Promise<SshClient>` (for reconnects). `ssh2` is an optional peer dependency; without it, `tcpQuery` and `webQuery` still work, and default `sshQuery` throws `MissingDependencyError` naming `"ssh2"`.
- `webQuery({ url, apiKey, fetch })`: accepts any `typeof fetch`.
- Custom `QueryTransportDescriptor`: implement `{ open, supportsNotifications, remoteHost, onSessionOpen }` directly to plug in a completely custom transport.

## Events, keepalive, and reconnection

A query client registers for no events unless `events` names categories, and fetches no roster then. It sends nothing of its own while idle, resends no command and paces none: the server closes a raw TCP or SSH session after 300 seconds without a command, and the answers to flooding and idle keepalive are yours via `lineMiddleware` (see [flood control](flood-control.md)).

A query client delivers the events its categories carry: `serverEdited` comes under `server`; the channel events, `clientEnter`, `clientLeave` and `clientMoved` under `channel`; and `textMessage` under the three text categories. `QueryEventsOption` has the full table. The voice client's events about clients' updates, group changes, subscriptions, plugin commands and typing are not sent to a ServerQuery connection by TeamSpeak 3 or by TeamSpeak 6 over SSH, so the query client does not offer them.

`defaultQueryShouldRetry` is the default `reconnect.shouldRetry` policy for `QueryClient`: it stops retrying permanent auth/target failures (refused `login` or `use`, `QueryAuthError`, `GuestAccessError`, `SshHostKeyError`, `MissingDependencyError`, bans, insufficient permissions) while retrying transient network drops and flood refusals (`524`).

`serverFamily` reports which generation the server is, read from its own `version` answer, `remoteHost` reports the connected bare host (for TCP/SSH), and `transport` reads back the live connection for `stats`.

## SSH host keys

`sshQuery` checks the server's host key before it sends the login, and there is no default for how: the login is a credential, normally `serveradmin`'s, and a client that accepts any key hands it to whatever answers the port. Give exactly one of these policies, or `sshQuery` refuses to be built, naming all three:

```typescript
import { QueryClient, sshQuery } from "@honeybbq/teamspeak/query";

const client = new QueryClient({
  transport: sshQuery({
    host: "ts.example.com",
    username: "serveradmin",
    password: process.env.QUERY_PASSWORD!,
    knownHosts: "/etc/ssh/ssh_known_hosts",
  }),
});
```

- `knownHosts`: the path of an OpenSSH `known_hosts` file, read each time a connection is attempted and never found on its own: `~/.ssh/known_hosts` is used only if you name it. The check is `StrictHostKeyChecking=yes`: a host the file does not mention is refused, so is one recorded with another key, and so is a key a `@revoked` line names. Plain, `[host]:port` and hashed (`ssh-keygen -H`) entries are read. The query port is not 22, so record it as `ssh-keyscan -p 10022 ts.example.com`, which writes `[ts.example.com]:10022`; an entry for port 22 does not vouch for 10022.
- `hostKey`: your own check, `(key) => void`, that throws to refuse. `key` has the host, port, `keyType`, the key's bytes and its `fingerprint`, the `SHA256:…` that `ssh-keygen -lf` prints. It has to be synchronous and return nothing: a returned value, a `false` included, or a promise is refused rather than guessed at.
- `insecureIgnoreHostKey: true`: accept any key. It gives up what the host key is for, and is for a test or a throwaway server.

A key that is refused fails the connection with an `SshHostKeyError`, whose `cause` says why, and nothing was sent: the password has not left the process. Reconnection does not retry it. A connection you supply yourself through `connection` is checked by whoever made it, so these options are refused there.

**`@experimental`**: this entry point is marked `@experimental` in 1.0 and may change in a minor release as the `QueryTransportDescriptor` contract settles across TeamSpeak 3, TeamSpeak 6, and non-Node runtimes. Pin a version and read the changelog if you depend on it.
