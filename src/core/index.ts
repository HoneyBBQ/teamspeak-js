/**
 * What every TeamSpeak connection shares: the command language, ids, errors,
 * and the typed commands that run on any connection able to execute a command.
 *
 * The voice client is in `@honeybbq/teamspeak/client`.
 *
 * @module @honeybbq/teamspeak
 */

// Escaping, for a raw line sent with a client's `exec`.
export { escape, unescape } from "./command/command.js";

// Requests and the connections that execute them.
export type {
  CommandExecutor,
  CommandOptions,
  CommandRequest,
  ParamValue,
} from "./command/request.js";

// Branded ids: a ChannelID cannot be passed where a ClientID is meant.
export {
  asAPIKeyID,
  asBanID,
  asChannelID,
  asClientFileTransferID,
  asMessageID,
  asServerFileTransferID,
  asServerID,
  asChannelGroupID,
  asClientDBID,
  asClientID,
  asIconID,
  asPermissionID,
  asServerGroupID,
  asUID,
  asChannelUID,
} from "./command/ids.js";
export type {
  APIKeyID,
  BanID,
  ClientFileTransferID,
  MessageID,
  ServerFileTransferID,
  ServerID,
  ChannelGroupID,
  ChannelID,
  ClientDBID,
  ClientID,
  IconID,
  PermissionID,
  ServerGroupID,
  UID,
  ChannelUID,
} from "./command/ids.js";

export {
  TeamspeakError,
  ServerError,
  CommandTimeoutError,
  NotConnectedError,
  NoDataError,
  AlreadyConnectedError,
  floodWaitMs,
} from "./errors.js";
export { ErrorCode } from "./errorcode.js";
export { Reason } from "./reason.js";

// Small-integer enumerations, as named values and types.
export {
  APIKeyScope,
  BannerMode,
  BindingSubsystem,
  ClientType,
  Codec,
  CodecEncryptionMode,
  isValueOf,
  GroupAutoUpdateType,
  GroupNameMode,
  GroupType,
  HostMessageMode,
  LogLevel,
  PermissionTarget,
  TextMessageTarget,
  PrivilegeKeyType,
  VirtualServerStatus,
} from "./enums.js";

// Permissions, by id or by name.
export { permissionByID, permissionByName } from "./permission.js";
export { PermissionName } from "./permission-name.js";
export { CommandName } from "./command-name.js";
export { NotificationName } from "./notification-name.js";
export { PropertyName } from "./property-name.js";
export type { Permission } from "./permission.js";

export {
  noopLogger,
  consoleLogger,
  ClientStatus,
  ServerExtension,
  ServerFamily,
  serverFamilyForVersion,
  UIDAlgorithm,
  uidAlgorithmForVersion,
} from "./types.js";
export type {
  ClientVersion,
  Listener,
  Unsubscribe,
  CommandMiddleware,
  CommandLine,
  LineMiddleware,
  LineOptions,
  LineSender,
  FileDownloadInfo,
  FileUploadInfo,
  Logger,
} from "./types.js";

// Standard Web byte stream primitives shared by transfer modules.
export { fromNodeWritable } from "./bytes.js";
export type { ByteSink, ByteSource } from "./bytes.js";

// The events a server sends, shared by every client.
export type {
  TextMessageEvent,
  ClientMovedEvent,
  ClientLeaveEvent,
  KickedEvent,
  ClientEnterEvent,
  ChannelCreatedEvent,
  ChannelEditedEvent,
  ChannelMovedEvent,
  ChannelDeletedEvent,
  ChannelDescriptionChangedEvent,
  ChannelPasswordChangedEvent,
  ServerEditedEvent,
  ChannelSubscribedEvent,
  ChannelUnsubscribedEvent,
  PluginCommandEvent,
  ClientChatComposingEvent,
  ClientChatClosedEvent,
  ClientUpdatedEvent,
  ClientServerGroupEvent,
  ClientServerGroupAddedEvent,
  ClientServerGroupRemovedEvent,
  ClientChannelGroupChangedEvent,
  Invoked,
  PokeEvent,
  VoiceDataEvent,
  NotificationEvent,
  ConnectedEvent,
  DisconnectedEvent,
  ServerEventMap,
  SessionEventMap,
} from "./events.js";

// Reconnection policy, whose retry decision each client supplies.
export { backoffDelay, defaultBackoffPolicy } from "./reconnect.js";
export type { BackoffPolicy, ReconnectOptions } from "./reconnect.js";

// Typed commands, one module per area of the protocol.
export {
  createChannel,
  editChannel,
  deleteChannel,
  listChannels,
  getChannelInfo,
  findChannels,
  moveChannel,
  addChannelPermission,
  addChannelPermissions,
  deleteChannelPermissions,
  deleteChannelPermission,
  listChannelPermissions,
  listChannelClientPermissions,
  addChannelClientPermission,
  addChannelClientPermissions,
  deleteChannelClientPermissions,
  deleteChannelClientPermission,
} from "./api/channels.js";
export type {
  ChannelSettings,
  ChannelCreateOptions,
  ChannelEditOptions,
  ChannelDeleteOptions,
  ChannelMatch,
  ChannelMoveOptions,
} from "./api/channels.js";

export {
  applyClientChanges,
  listClients,
  getClientProperties,
  getClientConnectionInfo,
  moveClient,
  moveClients,
  kickClient,
  kickClients,
  pokeClient,
  sendPluginCommand,
  sendChatComposing,
  closePrivateChat,
  updateClient,
  editClient,
  findClients,
  getClientIDs,
  getClientUIDByID,
  getClientUIDInfoByID,
  getClientDBIDByUID,
  getClientNameByDBID,
  getClientNameByUID,
  setClientChannelGroup,
  listClientDatabase,
  iterateClientDatabase,
  findClientDatabase,
  findClientDatabaseByUID,
  getClientDatabaseInfo,
  editClientDatabase,
  deleteClientDatabase,
  listClientPermissions,
  addClientPermission,
  addClientPermissions,
  deleteClientPermission,
  deleteClientPermissions,
  setCustomProperty,
  deleteCustomProperty,
  listCustomProperties,
  findCustomProperty,
  ConnectionTrafficClass,
} from "./api/clients.js";
export type {
  ClientEntry,
  ClientChanges,
  ClientListOptions,
  ClientTraffic,
  PacketLoss,
  ClientConnectionInfo,
  ClientMoveOptions,
  ClientsMoveOptions,
  KickReason,
  ClientKickOptions,
  ClientsKickOptions,
  PluginCommandTarget,
  ClientUpdateOptions,
  ClientEditOptions,
  ClientMatch,
  ClientFindOptions,
  ClientUIDInfo,
  ClientDatabaseName,
  ClientDatabaseEntry,
  ClientDatabasePageOptions,
  ClientDatabaseEditOptions,
  ClientPermissionOptions,
  ClientPermissionValue,
  CustomProperty,
  CustomPropertyMatch,
} from "./api/clients.js";

export {
  listServerGroups,
  getServerInfo,
  editServer,
  getHostInfo,
  getInstanceInfo,
  editInstance,
  listBindings,
  getVersion,
  whoAmI,
  getConnectionInfo,
  getServerIDByPort,
  createServerGroup,
  deleteServerGroup,
  renameServerGroup,
  copyServerGroup,
  addClientToServerGroup,
  removeClientFromServerGroup,
  listServerGroupClients,
  getServerGroupsByClient,
  addClientsToServerGroup,
  removeClientsFromServerGroup,
  listServerGroupPermissions,
  addServerGroupPermission,
  addServerGroupPermissions,
  deleteServerGroupPermissions,
  deleteServerGroupPermission,
  addServerGroupPermissionByType,
  addServerGroupPermissionsByType,
  deleteServerGroupPermissionsByType,
  deleteServerGroupPermissionByType,
  listTempPasswords,
  addTempPassword,
  deleteTempPassword,
} from "./api/server.js";
export type {
  ServerGroup,
  PropertyValue,
  ServerSettings,
  InstanceSettings,
  Binding,
  BindingListOptions,
  ServerVersion,
  WhoAmI,
  ServerConnectionInfo,
  ServerGroupClientListOptions,
  ServerGroupMember,
  ServerGroupRef,
  ServerGroupPermissionOptions,
  ServerGroupPermissionValue,
  TempPassword,
  TempPasswordOptions,
} from "./api/server.js";

export {
  listChannelGroups,
  createChannelGroup,
  deleteChannelGroup,
  renameChannelGroup,
  copyChannelGroup,
  listChannelGroupClients,
  listChannelGroupPermissions,
  addChannelGroupPermission,
  addChannelGroupPermissions,
  deleteChannelGroupPermissions,
  deleteChannelGroupPermission,
  listPermissions,
  getPermissionIDByName,
  findPermission,
  getOwnPermission,
  getOwnPermissions,
  getPermissionOverview,
  resetPermissions,
  listPrivilegeKeys,
  addPrivilegeKey,
  deletePrivilegeKey,
  usePrivilegeKey,
} from "./api/groups.js";
export type {
  ChannelGroup,
  GroupDeleteOptions,
  ChannelGroupClientListOptions,
  ChannelGroupMembership,
  PermissionInfo,
  PermissionLocation,
  OwnPermission,
  PermissionOverviewValue,
  PermissionOverviewEntry,
  PrivilegeKey,
  PrivilegeKeyOptions,
} from "./api/groups.js";

export {
  listBans,
  findBans,
  addBan,
  banClient,
  banClients,
  deleteBan,
  deleteAllBans,
  listComplaints,
  addComplaint,
  deleteComplaint,
  deleteAllComplaints,
  listMessages,
  getMessage,
  sendOfflineMessage,
  deleteMessage,
  updateMessageFlag,
  sendPrivateMessage,
  sendChannelMessage,
  sendServerMessage,
  viewLog,
  addLog,
} from "./api/moderation.js";
export type {
  BanEntry,
  BanListOptions,
  BanCriteria,
  BanFields,
  BanOptions,
  BanClientOptions,
  BanClientsOptions,
  Complaint,
  ComplaintListOptions,
  OfflineMessage,
  MessageFlags,
  LogPage,
  LogViewOptions,
} from "./api/moderation.js";

export {
  listFiles,
  listFilesRecursive,
  getFileInfo,
  deleteFile,
  createDirectory,
  renameFile,
  stopFileTransfer,
  listActiveTransfers,
  initFileUpload,
  initFileDownload,
} from "./api/files.js";
export type {
  FileEntry,
  FileOptions,
  FileTreeEntry,
  FileTreeOptions,
  FileRenameOptions,
  FileTransferStopOptions,
  ActiveTransfer,
  FileUploadOptions,
  FileDownloadOptions,
} from "./api/files.js";

export { avatarFileName, removeAvatar } from "./api/avatars.js";

export {
  iconIDOf,
  iconFileName,
  removeIcon,
  setChannelIcon,
  setServerGroupIcon,
  setChannelGroupIcon,
  setClientIcon,
  setServerIcon,
} from "./api/icons.js";

export {
  addAPIKey,
  listAPIKeys,
  deleteAPIKey,
  listQueryLogins,
  addQueryLogin,
  deleteQueryLogin,
  setQueryLogin,
} from "./api/credentials.js";
export type {
  APIKey,
  APIKeyCreated,
  APIKeyOptions,
  APIKeyListOptions,
  QueryLogin,
  QueryLoginCreated,
  QueryLoginListOptions,
  QueryLoginAddOptions,
} from "./api/credentials.js";

export {
  listServers,
  createServer,
  startServer,
  stopServer,
  deleteServer,
  stopInstance,
  sendGlobalMessage,
  createServerSnapshot,
  deployServerSnapshot,
} from "./api/instance.js";
export type {
  VirtualServer,
  ServerListOptions,
  ServerCreated,
  ServerStopOptions,
  ServerDeleteOptions,
  ServerSnapshot,
  ServerSnapshotOptions,
  ServerSnapshotDeployOptions,
  ChannelMapping,
} from "./api/instance.js";
export { applyChannelChanges } from "./api/command.js";
export type {
  BatchOptions,
  Channel,
  ChannelChanges,
  PagingOptions,
  PermissionEntry,
  PermissionValue,
} from "./api/command.js";
export { ChannelTree } from "./channel-tree.js";
