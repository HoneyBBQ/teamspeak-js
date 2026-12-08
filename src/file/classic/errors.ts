import { TeamspeakError } from "@honeybbq/teamspeak";

/** A file transfer connection failed: it could not be opened, or broke during the transfer. */
export class FileTransferError extends TeamspeakError {
  /** {@inheritDoc @honeybbq/teamspeak!TeamspeakError.kind} */
  static override readonly kind: string = "FileTransferError";
  static {
    // On the prototype, not the instance, as built-in errors do: an own `name`
    // would be enumerable and show up in JSON.stringify and object spread.
    Object.defineProperty(this.prototype, "name", {
      value: "FileTransferError",
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}
