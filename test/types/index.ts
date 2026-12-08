import { asChannelID, listChannels } from "@honeybbq/teamspeak";
import { Client, generateIdentitySync, type ViewServer } from "@honeybbq/teamspeak/client";
import { FileTransfer, listFiles, uploadFile } from "@honeybbq/teamspeak/file/classic";
import { S3Files, uploadS3File } from "@honeybbq/teamspeak/file/s3";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";
import { Streams } from "@honeybbq/teamspeak/stream";
import * as versions from "@honeybbq/teamspeak/versions";

export async function main(): Promise<void> {
  await using client = new Client(generateIdentitySync(8), "127.0.0.1:9987", "types", {});
  using _stop = client.on("connected", () => {});
  await client.connect();

  const server: ViewServer = client.view.server;
  const addr: string = client.address;
  const host: string | undefined = client.remoteHost;

  const ft = new FileTransfer(client);
  const s3 = new S3Files(client);
  const streams = new Streams(client);
  const query = new QueryClient({
    transport: webQuery({ url: "http://127.0.0.1:10080", apiKey: "example-key" }),
  });

  console.log(
    await listChannels(client),
    Object.keys(versions).length,
    ft,
    s3,
    streams,
    query,
    listFiles,
    uploadFile,
    uploadS3File,
    asChannelID(1),
    server.name,
    addr,
    host,
  );
}
