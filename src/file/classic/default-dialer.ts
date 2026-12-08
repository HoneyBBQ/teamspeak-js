/**
 * Pure-JS fallback file transfer dialer for non-Node runtimes (browsers,
 * Cloudflare Workers, Deno/Bun without `node:net` condition).
 *
 * Mapped via the private `"#file-dialer"` conditional import under the
 * `"default"` condition.
 */

import { FileTransferError } from "./errors.js";
import type { FileTransferDialer, FileTransferStream } from "./types.js";

/**
 * Fallback dialer that rejects with a {@link FileTransferError} instructing
 * non-Node callers to supply a custom {@link FileTransferDialer}.
 */
export const defaultFileTransferDialer: FileTransferDialer = (
  _host: string,
  _port: number,
  _options?: { readonly signal?: AbortSignal | undefined },
): Promise<FileTransferStream> =>
  Promise.reject(
    new FileTransferError(
      "classic file transfer has no default TCP dialer in this runtime: pass a custom dialer via options.dialer or FileTransfer defaults",
    ),
  );
