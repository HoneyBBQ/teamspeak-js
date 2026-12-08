import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * Default WebQuery fetch for Node.js, over `node:http` or `node:https` by the
 * URL's scheme: a POST with a string body, answered with a `Response`.
 *
 * Uses `node:http`/`node:https` rather than global `fetch` (undici) because
 * the Fetch standard blocks port 10080, WebQuery's default port. An HTTPS
 * certificate is verified the way Node does by default.
 */
export const defaultWebFetch: typeof globalThis.fetch = (
  url: string | URL | Request,
  init?: RequestInit,
): Promise<Response> =>
  new Promise<Response>((resolve, reject) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
    const request = new URL(href).protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(
      href,
      {
        method: init?.method,
        headers: init?.headers as Record<string, string> | undefined,
        ...(init?.signal ? { signal: init.signal } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 0,
              statusText: res.statusMessage ?? "",
            }),
          ),
        );
      },
    );
    req.on("error", reject);
    req.end(init?.body as string | undefined);
  });
