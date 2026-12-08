import type { AvatarOwnerClient, FileClient } from "@honeybbq/teamspeak/file/classic";
import type { S3AvatarClient, S3CapableClient } from "@honeybbq/teamspeak/file/s3";
import type { StreamsClient } from "@honeybbq/teamspeak/stream";
import type { Client } from "./client.js";

// A voice Client satisfies every subpath narrow port: these stop compiling
// when Client and the interfaces it is read through drift apart.
export const attachable: (client: Client) => StreamsClient = (client) => client;
export const fileClient: (client: Client) => FileClient = (client) => client;
export const avatarOwnerClient: (client: Client) => AvatarOwnerClient = (client) => client;
export const s3CapableClient: (client: Client) => S3CapableClient = (client) => client;
export const s3AvatarClient: (client: Client) => S3AvatarClient = (client) => client;
