/**
 * TeamSpeak 6 streams, the screen share: finding the streams of the clients in
 * view, publishing one, and watching one.
 *
 * TeamSpeak does not document the protocol. The live tests run it against the
 * TeamSpeak 6 server 6.0.0-beta13.1, interop with the TeamSpeak 6 client
 * 6.0.0-beta5 was observed by hand, and a TeamSpeak update may break it.
 *
 * Only the signalling is in this package. The video itself travels over WebRTC
 * between the publisher and each viewer, which the application brings: SDP and
 * ICE candidates are strings here, handed to and taken from any WebRTC stack.
 * There is no WebRTC dependency.
 *
 * ```ts
 * import { Streams } from "@honeybbq/teamspeak/stream";
 *
 * const streams = new Streams(client);
 * const view = await streams.watch(streamId);
 * ```
 *
 * @experimental This entry point is new and may change in a minor release: the
 * TeamSpeak 6 stream signalling protocol is undocumented and still settling.
 * Pin a version and read the changelog if you depend on it.
 *
 * @module @honeybbq/teamspeak/stream
 */

export { Streams } from "./streams.js";
export {
  StreamEndedError,
  StreamJoinDeniedError,
  StreamPayloadTooLargeError,
  StreamsUnsupportedError,
  StreamTransportUnsupportedError,
} from "./errors.js";
export type {
  IceCandidate,
  JoinAcceptOptions,
  JoinDenyOptions,
  JoinRequest,
  JoinRequestClosed,
  JoinRequestEvents,
  Peer,
  PeerClosed,
  PeerEvents,
  PublishedStream,
  PublishedStreamEvents,
  PublishOptions,
  RawSignal,
  StreamEnded,
  StreamInfo,
  StreamsClient,
  StreamsEventMap,
  StreamsOptions,
  StreamStopOptions,
  StreamStoppedEvent,
  StreamView,
  StreamWarning,
  StreamViewerEvent,
  ViewerIdentity,
  ViewerPeer,
  WatchOptions,
} from "./types.js";
export {
  JoinRequestCloseCause,
  JoinRequestEventName,
  JoinRequestState,
  PeerCloseCause,
  PeerEventName,
  PublishedStreamEventName,
  StreamAccessibility,
  StreamEndCause,
  StreamsEventName,
  StreamSource,
  StreamTransport,
  StreamWarningCode,
} from "./types.js";
export { StreamCommandName, StreamNotificationName } from "./wire.js";
