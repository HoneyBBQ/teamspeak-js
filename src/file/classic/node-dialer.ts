/**
 * Default Node.js TCP dialer for classic TeamSpeak file transfer.
 *
 * Mapped via the private `"#file-dialer"` conditional import under the `"node"`
 * condition so non-Node bundlers never pull `node:net` into their module graph.
 */

import { connect } from "node:net";
import { FileTransferError } from "./errors.js";
import { fromNodeSocket } from "./node-socket.js";
import type { FileTransferDialer, FileTransferStream } from "./types.js";
import { abortReason } from "./util.js";

/**
 * Default Node.js classic file transfer dialer backed by `node:net` and
 * {@link fromNodeSocket}. Resolves once the TCP connection is established and
 * rejects on dial error or abort (structurally `stage: "dial"`).
 */
export const defaultFileTransferDialer: FileTransferDialer = (
  host: string,
  port: number,
  options?: { readonly signal?: AbortSignal | undefined },
): Promise<FileTransferStream> => {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(abortReason(signal));
  }

  return new Promise<FileTransferStream>((resolve, reject) => {
    const socket = connect({ host, port });

    const cleanup = (): void => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      socket.off("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };

    const destroyQuietly = (): void => {
      const swallow = (): void => {};
      socket.on("error", swallow);
      socket.once("close", () => socket.off("error", swallow));
      socket.destroy();
    };

    const onConnect = (): void => {
      cleanup();
      resolve(fromNodeSocket(socket));
    };

    const onError = (error: Error): void => {
      cleanup();
      destroyQuietly();
      reject(
        new FileTransferError(`file transfer connection failed: ${error.message}`, {
          cause: error,
        }),
      );
    };

    const onClose = (): void => {
      cleanup();
      reject(new FileTransferError("file transfer connection closed before connecting"));
    };

    const onAbort = (): void => {
      cleanup();
      destroyQuietly();
      reject(abortReason(signal!));
    };

    socket.once("connect", onConnect);
    socket.once("error", onError);
    socket.once("close", onClose);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};
