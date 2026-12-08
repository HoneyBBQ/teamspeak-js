/**
 * Branded file transfer identifiers and negotiation results for classic
 * TeamSpeak file transfer.
 */

/** The client's id for a file transfer (`clientftfid`), a 16-bit value it chooses. */
export type ClientFileTransferID = number & { readonly __brand: "ClientFileTransferID" };

/** The server's id for a file transfer (`serverftfid`), a 16-bit value. */
export type ServerFileTransferID = number & { readonly __brand: "ServerFileTransferID" };

const MAX_UINT16 = 0xffff;

function uint16InRange(v: number, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_UINT16) {
    throw new RangeError(`${what} is an integer from 0 to ${MAX_UINT16}, not ${String(v)}`);
  }
  return v;
}

/** Brand the client's id for a file transfer, an integer from 0 to 65535. */
export const asClientFileTransferID = (v: number): ClientFileTransferID =>
  uint16InRange(v, "a client file transfer id") as ClientFileTransferID;

/** Brand the server's id for a file transfer, an integer from 0 to 65535. */
export const asServerFileTransferID = (v: number): ServerFileTransferID =>
  uint16InRange(v, "a server file transfer id") as ServerFileTransferID;

/** A negotiated upload, as `initFileUpload` returns it: what to dial and send. */
export interface FileUploadInfo {
  /** The key that identifies the transfer on the file transfer connection. */
  readonly fileTransferKey: string;
  /** The file's whole size in bytes, as the negotiation declared it. */
  readonly size: bigint;
  /**
   * Where the upload continues from, in bytes: 0 for a fresh upload, and with
   * `resume` the size of the partial file the server holds. The data to send
   * is the file from here on.
   */
  readonly seekPosition: bigint;
  /** The client's id for the transfer. */
  readonly clientFileTransferID: ClientFileTransferID;
  /** The server's id for the transfer. */
  readonly serverFileTransferID: ServerFileTransferID;
  /** The file transfer port to dial, on the host the connection uses. */
  readonly port: number;
}

/** A negotiated download, as `initFileDownload` returns it: what to dial and receive. */
export interface FileDownloadInfo {
  /** The key that identifies the transfer on the file transfer connection. */
  readonly fileTransferKey: string;
  /** The file's whole size in bytes, whatever `seekPosition` is. */
  readonly size: bigint;
  /**
   * Where the download starts from, in bytes, as it was asked for: the server
   * sends the file from here to its end, `size` less this many bytes.
   */
  readonly seekPosition: bigint;
  /** The client's id for the transfer. */
  readonly clientFileTransferID: ClientFileTransferID;
  /** The server's id for the transfer. */
  readonly serverFileTransferID: ServerFileTransferID;
  /** The file transfer port to dial, on the host the connection uses. */
  readonly port: number;
}
