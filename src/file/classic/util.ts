/**
 * Small pure-JS runtime utilities shared inside `@honeybbq/teamspeak/file/classic`.
 * Not exported from the package entry point.
 */

/** The reason an aborted signal gives, as an error. */
export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

/** Settle with `promise`, or reject as soon as `signal` aborts, whichever is first. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Report an error from a trace hook the way a throwing event listener's is
 * reported: rethrown on its own, as an uncaught exception.
 */
function reportHookError(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

/**
 * Call a trace hook, if there is one, and never let it touch what called it:
 * a throw, or the rejection of a promise it returns, is reported as a
 * throwing listener's is. The info is built only when there is a hook.
 */
export function callHook<I>(
  hook: ((info: I) => unknown) | undefined,
  owner: object | undefined,
  info: () => I,
): void {
  if (hook === undefined) return;
  try {
    const result = hook.call(owner, info());
    if (result !== null && typeof result === "object" && "then" in result) {
      Promise.resolve(result).then(undefined, reportHookError);
    }
  } catch (error) {
    reportHookError(error);
  }
}

/** Format `host` and `port` as `host:port`, bracketing IPv6 literals. */
export function formatHostPort(host: string, port: number | string): string {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return bare.includes(":") ? `[${bare}]:${String(port)}` : `${bare}:${String(port)}`;
}

/** Whether `value` is a Web `ReadableStream`. */
export function isReadableStream(value: unknown): value is ReadableStream<Uint8Array> {
  return (
    typeof value === "object" &&
    value !== null &&
    "getReader" in value &&
    typeof (value as { getReader?: unknown }).getReader === "function"
  );
}
