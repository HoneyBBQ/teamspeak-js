import { TeamspeakError } from "@honeybbq/teamspeak";

/**
 * Default WebQuery fetch for non-Node runtimes (browsers, edge workers, Deno,
 * Bun): delegates to `globalThis.fetch`.
 */
export const defaultWebFetch: typeof globalThis.fetch = (
  input: Parameters<typeof globalThis.fetch>[0],
  init?: Parameters<typeof globalThis.fetch>[1],
): ReturnType<typeof globalThis.fetch> => {
  if (typeof globalThis.fetch !== "function") {
    return Promise.reject(
      new TeamspeakError(
        "globalThis.fetch is not available in this runtime; pass a custom `fetch` option to webQuery()",
      ),
    );
  }
  return globalThis.fetch(input, init);
};
