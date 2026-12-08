import { ErrorCode, ServerError, TeamspeakError } from "@honeybbq/teamspeak";
import { buildCommandOrdered, parseCommand, splitCommandRows } from "../core/internal.js";
import { GuestAccessError } from "./errors.js";
import { trimTrailingSlashes } from "./trim.js";
import type { QueryTransport, QueryTransportDescriptor, QueryTransportStats } from "./transport.js";
// Wave 3: switch to "#web-fetch"
import { defaultWebFetch } from "./node-web-fetch.js";

const utf8Encoder = new TextEncoder();

/**
 * A WebQuery request that failed with an HTTP status and no TeamSpeak error in
 * its answer: a wrong or missing api key, a server that is not a WebQuery. A
 * refusal from the server itself carries a TeamSpeak code and is a
 * `ServerError` instead.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export class WebQueryHttpError extends TeamspeakError {
  /** {@inheritDoc @honeybbq/teamspeak!TeamspeakError.kind} */
  static override readonly kind: string = "WebQueryHttpError";
  static {
    Object.defineProperty(this.prototype, "name", {
      value: "WebQueryHttpError",
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }

  /** The HTTP status. */
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`WebQuery answered HTTP ${status}${statusText === "" ? "" : ` ${statusText}`}`);
    this.status = status;
  }
}

/**
 * Who a WebQuery request is made as: the owner of an api key, or a guest.
 *
 * TeamSpeak 6 beta13 and later run a request that carries no api key in the
 * `guest` scope, with the Guest Server Query group's permissions: `version`
 * and `whoami` answer, and a command outside the guest scope is refused with
 * 5120 ("command not allowed for guest access") over HTTP 401. A server
 * started with `--query-http-allow-guest=0` refuses a request without a key.
 *
 * A guest connection is a choice made out loud: a missing or empty `apiKey`
 * is an error and never becomes one.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export type WebCredentials =
  | {
      /** The api key, sent as `x-api-key`; it replaces `login`. */
      readonly apiKey: string;
      /** Left out: an api key is not a guest's. */
      readonly guest?: never;
    }
  | {
      /** Only `true` is a value: send no api key and run as the server's guest. */
      readonly guest: true;
      /** Left out: a guest sends no api key. */
      readonly apiKey?: never;
    };

/**
 * How a WebQuery is reached.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export type WebQueryOptions = WebCredentials & {
  /**
   * The server's base URL, such as `http://127.0.0.1:10080` or
   * `https://ts.example.com:10443`. The default `fetch` speaks `http:` and
   * `https:` and refuses any other scheme.
   */
  readonly url: string;
  /**
   * The virtual server to address; `use` changes it. Unset leaves the server out
   * of the path, which TeamSpeak 6 reads as the instance. TeamSpeak 3 runs every
   * command on a virtual server even then, so an instance command such as
   * `queryloginadd client_login_name=…` answers 1539 there.
   */
  readonly serverID?: number | bigint | undefined;
  /**
   * The `fetch` to use. On Node.js, defaults to a requester over `node:http` or
   * `node:https` (since global `fetch` blocks port 10080 as a Fetch bad port);
   * on non-Node runtimes, defaults to `globalThis.fetch`.
   *
   * Over HTTPS on Node.js the default verifies the server's certificate against
   * the trust store Node uses, and never skips that. A server whose certificate
   * comes from a private CA, or is self-signed, is trusted one of two ways:
   * start Node with `NODE_EXTRA_CA_CERTS=ca.pem`, or pass a `fetch` that
   * trusts the CA, such as one over `node:https` with an `https.Agent` whose
   * `ca` is that certificate.
   */
  readonly fetch?: typeof fetch | undefined;
};

/** The answer WebQuery gives: rows, and the status of the command. */
interface WebAnswer {
  readonly body?: unknown;
  readonly status?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly extra_message?: unknown;
    readonly failed_permission?: unknown;
  };
}

function validateWebOptions(options: WebQueryOptions): WebQueryOptions {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("options is an object");
  }
  const raw = options as unknown as Record<string, unknown>;
  const url = raw["url"];
  if (typeof url !== "string" || url === "") {
    throw new TypeError("url is a non-empty string");
  }
  const fetchFn = raw["fetch"];
  if (fetchFn !== undefined && typeof fetchFn !== "function") {
    throw new TypeError("fetch is a function");
  }
  const guest = raw["guest"];
  if (guest !== undefined && guest !== true) {
    throw new TypeError("guest is `true` or left out: it is a decision, not a switch");
  }
  const apiKey = raw["apiKey"];
  if (guest === true) {
    if (apiKey !== undefined) {
      throw new TypeError("apiKey and guest were given together; a guest sends no api key");
    }
  } else if (typeof apiKey !== "string" || apiKey === "") {
    throw new TypeError(
      "apiKey is a non-empty string; to connect without one, as a guest, set guest to true",
    );
  }
  if (fetchFn === undefined) {
    const { protocol } = new URL(url);
    if (protocol !== "http:" && protocol !== "https:") {
      throw new TypeError(
        `WebQuery is reached over http: or https:, not ${protocol}; pass a fetch to use another scheme`,
      );
    }
  }
  const base = {
    url,
    serverID: options.serverID,
    fetch: fetchFn as typeof fetch | undefined,
  };
  return guest === true ? { ...base, guest: true } : { ...base, apiKey: apiKey as string };
}

/**
 * A {@link QueryTransport} over WebQuery, the HTTP interface of TeamSpeak 3
 * (3.12 and later) and TeamSpeak 6.
 *
 * Each command line becomes one request, `POST /<server>/<command>` with the
 * parameters as JSON, and the JSON answer is turned back into what a raw
 * connection would have sent: one line per row, then `error id=… msg=…`. The
 * client above sees one answer shape.
 *
 * WebQuery has no session, so two things differ. The api key replaces `login`,
 * which the server refuses; and `use` is answered here, by changing the server
 * the following requests address, since the server has no `use` either. It
 * also sends no notifications, so there is nothing to register for.
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export class WebQueryTransport implements QueryTransport {
  /** WebQuery has no session for the server to push a notification to. */
  readonly supportsNotifications = false;
  /** {@inheritDoc QueryTransport.onLine} */
  onLine: ((line: string) => void) | null = null;
  /** {@inheritDoc QueryTransport.onClose} */
  onClose: ((error: Error | undefined) => void) | null = null;

  #base: string;
  #apiKey: string | undefined;
  #prefix: string;
  #fetch: typeof fetch;
  #closed = false;
  #inFlight = new Set<AbortController>();
  #openedAt = new Date();
  #bytesSent = 0;
  #bytesReceived = 0;

  constructor(options: WebQueryOptions) {
    const validated = validateWebOptions(options);
    this.#base = trimTrailingSlashes(validated.url);
    this.#apiKey = validated.guest === true ? undefined : validated.apiKey;
    this.#prefix = validated.serverID === undefined ? "" : `/${validated.serverID}`;
    this.#fetch = validated.fetch ?? defaultWebFetch;
  }

  /**
   * Post one ServerQuery command over HTTP and deliver the server's answer rows
   * and trailing `error` line through {@link WebQueryTransport.onLine}.
   */
  async send(line: string, options?: { readonly signal?: AbortSignal }): Promise<void> {
    if (this.#closed) throw new Error("the query connection is closed");
    const rows = splitCommandRows(line)
      .map((row) => parseCommand(row))
      .filter((row) => row !== null);
    const name = rows[0]?.name ?? "";

    if (name === "use") {
      this.#use(rows[0]!.params);
      return;
    }

    const params = rows.map((row) => ({ ...row.params }));
    const body = JSON.stringify(params.length === 1 ? params[0] : params);
    // One controller per request: the command's own signal and `close()` both
    // end it, so a request nobody waits for any more is not left running.
    const abort = new AbortController();
    this.#inFlight.add(abort);
    const onAbort = (): void => abort.abort(options?.signal?.reason);
    if (options?.signal?.aborted === true) onAbort();
    else options?.signal?.addEventListener("abort", onAbort, { once: true });
    let response: Response;
    let answer: WebAnswer | undefined;
    try {
      response = await this.#fetch(`${this.#base}${this.#prefix}/${name}`, {
        method: "POST",
        headers: {
          ...(this.#apiKey === undefined ? {} : { "x-api-key": this.#apiKey }),
          "content-type": "application/json",
        },
        body,
        // The api key is a header, and a followed redirect would carry it to
        // whatever host the answer names: the 3xx is the answer.
        redirect: "manual",
        signal: abort.signal,
      });
      this.#bytesSent += utf8Encoder.encode(body).byteLength;

      let text: string | undefined;
      try {
        text = await response.text();
      } catch (error) {
        // An abort is the command's end, not an answer that was not JSON.
        if (abort.signal.aborted) throw error;
      }
      if (text !== undefined) {
        this.#bytesReceived += utf8Encoder.encode(text).byteLength;
        try {
          answer = JSON.parse(text) as WebAnswer;
        } catch {
          // Not JSON: nothing the server said about the command.
        }
      }
      // A fetch that ignores its signal still answers late. The command that
      // asked has given up, and the client may be waiting on the next one: its
      // lines must not be this answer's.
      if (abort.signal.aborted) throw abortReason(abort.signal);
    } finally {
      options?.signal?.removeEventListener("abort", onAbort);
      this.#inFlight.delete(abort);
    }
    const code = answer?.status?.code;
    if (typeof code !== "number") throw new WebQueryHttpError(response.status, response.statusText);

    const message = answer?.status?.message;
    const extra = answer?.status?.extra_message;
    const failed = answer?.status?.failed_permission;
    // A guest request refused with 5124 (`APIKeyMissing`) means the server
    // does not offer guest access (TeamSpeak 3 has none, and TeamSpeak 6 can
    // disable it).
    if (this.#apiKey === undefined && code === ErrorCode.APIKeyMissing) {
      const serverError = new ServerError(code, typeof message === "string" ? message : "", {
        extraMessage: typeof extra === "string" && extra !== "" ? extra : undefined,
        failedPermission: typeof failed === "string" && failed !== "" ? failed : undefined,
      });
      throw new GuestAccessError(serverError, code);
    }

    const rowsBody = answer?.body;
    for (const row of Array.isArray(rowsBody) ? rowsBody : []) {
      if (typeof row === "object" && row !== null) this.onLine?.(rowLine(row));
    }
    const tail = {
      ...(typeof extra === "string" && extra !== "" ? { extra_msg: extra } : {}),
      // WebQuery names the permission; a raw ServerQuery line carries an id.
      ...(typeof failed === "string" && failed !== "" ? { failed_permission: failed } : {}),
    };
    this.onLine?.(
      buildCommandOrdered("error", [
        ["id", String(code)],
        ["msg", typeof message === "string" ? message : ""],
        ...Object.entries(tail),
      ]),
    );
  }

  /** Report WebQuery transport identity, sanitized URL, open time, and byte counters. */
  stats(): QueryTransportStats {
    // The base URL as given, without a user or password a caller put in it.
    const url = new URL(this.#base);
    url.username = "";
    url.password = "";
    return {
      connectedAt: this.#openedAt,
      transport: "web",
      address: trimTrailingSlashes(url.toString()),
      bytesSent: this.#bytesSent,
      bytesReceived: this.#bytesReceived,
    };
  }

  /** Abort all in-flight HTTP requests and mark this transport closed. */
  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    // Nothing is waiting for these any more, and none may deliver a line.
    for (const request of this.#inFlight) {
      request.abort(new Error("the query connection is closed"));
    }
    this.onClose?.(undefined);
    return Promise.resolve();
  }

  /** `use sid=1`, or `use port=9987`, which WebQuery addresses as `/byport/9987`. */
  #use(params: Readonly<Record<string, string>>): void {
    const sid = params["sid"];
    const port = params["port"];
    if (sid !== undefined && /^\d+$/.test(sid)) this.#prefix = `/${sid}`;
    else if (port !== undefined && /^\d+$/.test(port)) this.#prefix = `/byport/${port}`;
    else {
      this.onLine?.(
        buildCommandOrdered("error", [
          ["id", "1538"],
          ["msg", "invalid parameter"],
        ]),
      );
      return;
    }
    this.onLine?.("error id=0 msg=ok");
  }
}

/**
 * Build a {@link QueryTransportDescriptor} for WebQuery, the HTTP interface of
 * TeamSpeak 3 (3.12 and later) and TeamSpeak 6.
 *
 * Declares `supportsNotifications: false` (so {@link QueryClient} refuses
 * `events` synchronously at construction) and `remoteHost: undefined` (WebQuery
 * may sit behind a reverse proxy and cannot supply a reliable peer host for
 * classic TCP file transfers).
 *
 * @experimental Part of the `@honeybbq/teamspeak/query` entry, which may
 * change in a minor release.
 */
export function webQuery(options: WebQueryOptions): QueryTransportDescriptor {
  const validated = validateWebOptions(options);
  return {
    supportsNotifications: false,
    remoteHost: undefined,
    open: async (openOptions) => {
      openOptions?.signal?.throwIfAborted();
      return new WebQueryTransport(validated);
    },
  };
}

/** Why an aborted request ended: the signal's own reason, as an error. */
function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("the WebQuery request was aborted");
}

/**
 * One JSON value as the text a command line carries: a string as it is, a
 * number as written, a boolean as `1` or `0`, and anything else (a null, a
 * nested object) as empty, which is a field the row did not carry. WebQuery
 * sends every value as a string, measured on TeamSpeak 3 and 6; this is for
 * a server that does not.
 */
function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  return "";
}

/** One answer row as a line of `key=value` fields. */
function rowLine(row: object): string {
  const fields = Object.entries(row).map(([key, value]) => [key, valueText(value)] as const);
  // buildCommandOrdered writes a name first; a row has none.
  return buildCommandOrdered("", fields).slice(1);
}
