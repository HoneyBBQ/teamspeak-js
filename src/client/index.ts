/**
 * A TeamSpeak client: it connects over the voice protocol, the way the
 * TeamSpeak application does, and sends and receives voice.
 *
 * Only what belongs to the voice protocol is exported here. The typed commands,
 * ids and errors every client shares come from `@honeybbq/teamspeak`; classic
 * and S3 file transfers live in `@honeybbq/teamspeak/file/classic` and
 * `@honeybbq/teamspeak/file/s3`.
 *
 * @module @honeybbq/teamspeak/client
 */

// The client
export { Client } from "./client.js";
export { EventName, GroupWhisperType, GroupWhisperScope, ResolveSource } from "./types.js";

export { Resolver, lookupTSDNS } from "./discovery/resolver.js";
export type { ResolverOptions, SrvRecord } from "./discovery/resolver.js";

export { ViewStatus } from "./view.js";
export type { ServerView, ViewChangedEvent, ViewReadyEvent, ViewServer } from "./view.js";

export type {
  EventMap,
  EventMiddleware,
  ServerEvent,
  ServerEventName,
  VoiceOptions,
  WhisperTargets,
  GroupWhisperTarget,
  AddrResolver,
  ClientOptions,
  ResolvedAddr,
  DatagramSocket,
  EventIterator,
  RoundTripEstimate,
  SocketFactory,
} from "./types.js";

export {
  HandshakeError,
  PuzzleTooHardError,
  InvalidAddressError,
  InvalidIdentityError,
  RemovedError,
  ConnectionTimeoutError,
  ConnectionStalledError,
} from "./errors.js";

// Commands only the voice protocol has.
export {
  getChannelDescription,
  getServerVariables,
  subscribeChannel,
  unsubscribeChannel,
  subscribeAllChannels,
  unsubscribeAllChannels,
  verifyServerPassword,
  verifyChannelPassword,
  muteClients,
  unmuteClients,
  setQueryLogin,
} from "./api/voice.js";

// Tracing a connection attempt
export { ConnectPhase } from "./trace.js";
export type {
  AttemptInfo,
  ClientTrace,
  ResolveStartInfo,
  ResolveDoneInfo,
  ConnectStartInfo,
  ConnectDoneInfo,
  HandshakeDoneInfo,
  SessionStartInfo,
  WelcomeDoneInfo,
  AttemptFailedInfo,
  ReconnectScheduledInfo,
  DisconnectStartInfo,
  DisconnectDoneInfo,
  SessionEndInfo,
  ReconnectStoppedInfo,
} from "./trace.js";

// Server capabilities, read from the handshake
export { unknownServerCapabilities } from "./capabilities.js";
export type { ServerCapabilities } from "./capabilities.js";

// Tracing points for diagnostics_channel subscribers
export { commandChannel, incomingChannel } from "./diagnostics.js";
export type { CommandTrace, IncomingTrace } from "./diagnostics.js";

// Reconnection policy
export { defaultClientShouldRetry } from "./reconnect.js";

// Identity
export {
  Identity,
  parseIdentity,
  generateIdentity,
  generateIdentitySync,
  uidFromPublicKey,
  MAX_SECURITY_LEVEL,
} from "./crypto/index.js";
export { MAX_VOICE_FRAME_SIZE } from "./transport/handler.js";
