import Link from "next/link";
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  CloudUpload,
  Code2,
  Cpu,
  Layers,
  MonitorPlay,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { ServerCodeBlock } from "fumadocs-ui/components/codeblock.rsc";
import { HeroThemeToggle, InstallCommand } from "@/components/install-command";
import { packageVersion, withBasePath } from "@/lib/shared";

const quickStartCode = `import { Client, generateIdentity } from "@honeybbq/teamspeak/client";
import { Codec, sendChannelMessage } from "@honeybbq/teamspeak";

const identity = await generateIdentity(8);
const client = new Client(identity, "ts.example.com", "TSBot", {
  serverPassword: process.env.TEAMSPEAK_SERVER_PASSWORD,
  defaultChannel: "Lobby",
  reconnect: {},
});

client.on("connected", ({ reconnected }) => {
  console.log(reconnected ? "Reconnected" : "Connected as", client.clientID);
});

client.on("textMessage", async (msg) => {
  if (msg.message === "!ping") {
    await sendChannelMessage(client, \`Pong, \${msg.invokerName}!\`);
  }
});

await client.connect({ signal: AbortSignal.timeout(15_000) });

for await (const frame of client.events("voiceData")) {
  // Per-speaker Opus packets with sequence numbers & monotonic timestamps
  if (frame.data.length > 0 && frame.codec === Codec.OpusVoice) {
    // Feed into your jitter buffer or decoder
  }
}`;

const features = [
  {
    icon: AudioLines,
    badge: "Opus 4 & 5",
    title: "Bidirectional Opus Voice",
    description:
      "Send and receive Opus voice and stereo music frames, whisper to clients, channels, or groups, and consume per-speaker packets with sequence numbers and arrival timestamps.",
    href: "/docs/guide#receiving-voice",
  },
  {
    icon: Terminal,
    badge: "TCP · SSH · WebQuery",
    title: "ServerQuery Everywhere",
    description:
      "Run the exact same typed command functions over raw TCP (10011), SSH (10022 with strict host-key verification), or HTTP/HTTPS WebQuery — including TS6 guest sessions.",
    href: "/docs/serverquery",
  },
  {
    icon: MonitorPlay,
    badge: "TeamSpeak 6",
    title: "TeamSpeak 6 Screen Share",
    description:
      "Discover, publish, and watch P2P screen and camera streams interoperable with the TeamSpeak 6 client. Plain SDP & ICE strings plug into browsers, Electron, or werift in Node.",
    href: "/docs/streams",
  },
  {
    icon: CloudUpload,
    badge: "TCP & Presigned HTTPS",
    title: "Classic & S3 File Transfer",
    description:
      "Dedicated ./file/classic (TCP 30033) and ./file/s3 (TeamSpeak 6 presigned HTTPS with SSRF egress guard) subpaths with Web Streams, avatars, icons, and bound handles.",
    href: "/docs/guide#file-transfers",
  },
  {
    icon: Cpu,
    badge: "Pure TypeScript",
    title: "Zero Native Addons",
    description:
      "Complete ECDH key exchange, RSA puzzle solver, and EAX-encrypted UDP voice transport written in pure TypeScript. No C++ node-gyp builds and no proprietary SDK.",
    href: "/docs/design",
  },
  {
    icon: Layers,
    badge: "Compile-Time Safety",
    title: "Branded IDs & Middleware",
    description:
      "Zero-cost branded ChannelID, ClientID, ClientDBID, and PermissionID catch mix-ups at compile time, while lineMiddleware paces commands around antiflood limits.",
    href: "/docs/flood-control",
  },
];

const entryPoints = [
  {
    specifier: "@honeybbq/teamspeak",
    summary:
      "Shared core: dual-protocol typed commands, branded IDs, ErrorCode, ChannelTree, Web Streams (ByteSource/ByteSink/fromNodeWritable), and event types. Zero node:*.",
    href: "/docs/api/core",
    stability: "Stable",
  },
  {
    specifier: "@honeybbq/teamspeak/client",
    summary:
      "UDP voice Client (address, remoteHost, typed view.server), immutable Identity, SRV/TSDNS Resolver, voice-only commands, and defaultClientShouldRetry.",
    href: "/docs/api/client",
    stability: "Stable",
  },
  {
    specifier: "@honeybbq/teamspeak/file/classic",
    summary:
      "Classic TCP (30033) file transfers, channel-0 avatars/icons, Web Streams data plane (FileTransferDialer, fromNodeSocket), and FileTransfer handle.",
    href: "/docs/api/file-classic",
    stability: "Stable",
  },
  {
    specifier: "@honeybbq/teamspeak/versions",
    summary:
      "Curated table of frozen signed ClientVersion descriptors accepted by TS3 & TS6 servers.",
    href: "/docs/api/versions",
    stability: "Stable",
  },
  {
    specifier: "@honeybbq/teamspeak/query",
    summary:
      "QueryClient with webQuery, tcpQuery, and sshQuery descriptors, querylogin* commands, and defaultQueryShouldRetry.",
    href: "/docs/api/query",
    stability: "@experimental",
  },
  {
    specifier: "@honeybbq/teamspeak/file/s3",
    summary:
      "TeamSpeak 6 S3 presigned HTTPS file transfers, SSRF egress guard, channel-0 S3 avatars/icons, and S3Files handle. Zero node:*.",
    href: "/docs/api/file-s3",
    stability: "@experimental",
  },
  {
    specifier: "@honeybbq/teamspeak/stream",
    summary:
      "TeamSpeak 6 P2P screen-share signalling (Streams, PublishedStream, StreamView). Zero node:* and zero Buffer.",
    href: "/docs/api/stream",
    stability: "@experimental",
  },
];

export default function HomePage() {
  return (
    <main className="flex flex-1 flex-col">
      <section className="ts-hero-grid relative overflow-hidden border-b border-fd-border">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-40 -z-10 mx-auto h-[460px] max-w-4xl rounded-full bg-gradient-to-b from-fd-primary/20 via-fd-primary/5 to-transparent blur-3xl"
        />

        <div className="mx-auto flex max-w-6xl flex-col items-center px-6 pt-16 pb-20 text-center sm:pt-24 sm:pb-28">
          <div className="mb-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/docs/migrating-to-1-0"
              className="group inline-flex items-center gap-2 rounded-full border border-fd-primary/30 bg-fd-primary/10 px-3.5 py-1 text-xs font-medium text-fd-primary transition-colors hover:bg-fd-primary/15"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-fd-primary" />
              <span>@honeybbq/teamspeak v{packageVersion}</span>
              <span className="text-fd-muted-foreground">&middot;</span>
              <span className="inline-flex items-center gap-1 text-fd-foreground/90">
                Migration guide
                <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
              </span>
            </Link>
            <HeroThemeToggle />
          </div>

          <div className="mb-6">
            <img
              src={withBasePath("/banner-light.svg")}
              alt="teamspeak-js"
              width={340}
              height={80}
              className="h-14 w-auto sm:h-16 dark:hidden"
            />
            <img
              src={withBasePath("/banner-dark.svg")}
              alt="teamspeak-js"
              width={340}
              height={80}
              className="hidden h-14 w-auto sm:h-16 dark:block"
            />
          </div>

          <h1 className="max-w-4xl text-balance text-4xl font-bold tracking-tight text-fd-foreground sm:text-5xl lg:text-6xl">
            A complete TeamSpeak client in{" "}
            <span className="bg-gradient-to-r from-[#E8540F] to-[#FF8A4C] bg-clip-text text-transparent">
              pure TypeScript
            </span>
            .
          </h1>

          <p className="mt-5 max-w-2xl text-pretty text-base leading-relaxed text-fd-muted-foreground sm:text-lg">
            Bidirectional Opus voice, ServerQuery over TCP/SSH/WebQuery, TeamSpeak 6 screen-share
            signalling, and S3 file transfers via{" "}
            <code className="rounded-md border border-fd-border bg-fd-muted px-1.5 py-0.5 font-mono text-sm font-medium text-fd-foreground">
              @honeybbq/teamspeak
            </code>
            . Built for TeamSpeak 3 &amp; 6 with zero native addons and no proprietary SDK.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
            <Link
              href="/docs/guide"
              className="inline-flex items-center gap-2 rounded-xl bg-fd-primary px-5 py-2.5 text-sm font-semibold text-fd-primary-foreground shadow-md shadow-fd-primary/20 transition-all hover:opacity-95"
            >
              <BookOpen className="h-4 w-4" />
              Read the Guide
              <ArrowRight className="h-4 w-4" />
            </Link>
            <Link
              href="/docs/api"
              className="inline-flex items-center gap-2 rounded-xl border border-fd-border bg-fd-card px-5 py-2.5 text-sm font-semibold text-fd-foreground shadow-xs transition-colors hover:border-fd-primary/40 hover:bg-fd-muted"
            >
              <Code2 className="h-4 w-4 text-fd-primary" />
              API Reference
            </Link>
            <Link
              href="/docs"
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-medium text-fd-muted-foreground transition-colors hover:text-fd-foreground"
            >
              Architecture &amp; Overview
            </Link>
          </div>

          <div className="mt-10 flex w-full justify-center">
            <InstallCommand />
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-fd-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-fd-primary" />
              ECDH + RSA Puzzle + EAX-AES Transport
            </span>
            <span>&bull;</span>
            <span>TeamSpeak 3 &amp; TeamSpeak 6</span>
            <span>&bull;</span>
            <span>Node.js 22.12, 24 &amp; 26</span>
            <span>&bull;</span>
            <span>MIT Licensed</span>
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-6 py-20">
        <div className="mb-12 max-w-2xl">
          <p className="font-mono text-xs font-semibold tracking-wider text-fd-primary uppercase">
            Capabilities
          </p>
          <h2 className="mt-2 text-3xl font-bold tracking-tight text-fd-foreground sm:text-4xl">
            Everything the protocol speaks, in one typed vocabulary.
          </h2>
          <p className="mt-3 text-fd-muted-foreground">
            Whether you are building a real-time music/voice bot, an administrative ServerQuery
            service, or a WebRTC screen-share viewer, every module shares the same typed commands,
            branded IDs, and error hierarchy.
          </p>
        </div>

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((feature) => {
            const Icon = feature.icon;
            return (
              <Link
                key={feature.title}
                href={feature.href}
                className="group relative flex flex-col justify-between rounded-2xl border border-fd-border bg-fd-card p-6 transition-all hover:-translate-y-0.5 hover:border-fd-primary/45 hover:shadow-lg hover:shadow-fd-primary/5"
              >
                <div>
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-fd-primary/25 bg-fd-primary/10 text-fd-primary">
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="rounded-full border border-fd-border bg-fd-muted px-2.5 py-0.5 font-mono text-[11px] text-fd-muted-foreground">
                      {feature.badge}
                    </span>
                  </div>
                  <h3 className="text-lg font-semibold tracking-tight text-fd-foreground group-hover:text-fd-primary">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-fd-muted-foreground">
                    {feature.description}
                  </p>
                </div>
                <div className="mt-5 inline-flex items-center gap-1 text-xs font-semibold text-fd-primary">
                  <span>Explore docs</span>
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      <section className="border-t border-fd-border bg-fd-muted/35 py-20">
        <div className="mx-auto grid max-w-6xl gap-10 px-6 lg:grid-cols-12 lg:items-start">
          <div className="lg:col-span-7">
            <p className="font-mono text-xs font-semibold tracking-wider text-fd-primary uppercase">
              Quick Start
            </p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-fd-foreground sm:text-3xl">
              Connect, answer chat, and stream Opus in 25 lines
            </h2>
            <p className="mt-2 mb-6 text-sm text-fd-muted-foreground">
              Generate an Ed25519/ECDH identity, connect with an{" "}
              <code className="font-mono text-xs text-fd-foreground">AbortSignal</code> budget,
              handle serialized events, and iterate live audio frames with automatic bounded
              backpressure.
            </p>
            <div className="[&_figure]:my-0 [&_figure]:rounded-2xl [&_figure]:border-fd-border [&_figure]:shadow-md">
              <ServerCodeBlock lang="ts" code={quickStartCode} codeblock={{ title: "bot.ts" }} />
            </div>
          </div>

          <div className="flex flex-col gap-4 lg:col-span-5">
            <div>
              <p className="font-mono text-xs font-semibold tracking-wider text-fd-primary uppercase">
                Modular Architecture
              </p>
              <h2 className="mt-2 text-2xl font-bold tracking-tight text-fd-foreground sm:text-3xl">
                Seven orthogonal entry points
              </h2>
              <p className="mt-2 text-sm text-fd-muted-foreground">
                Depth-1 Star DAG with zero cross-imports and deliberately no{" "}
                <code className="font-mono text-xs text-fd-foreground">./file</code> barrel. Import
                only the protocol layer and stability tier your runtime needs.
              </p>
            </div>

            <div className="mt-2 flex flex-col gap-3">
              {entryPoints.map((entry) => (
                <Link
                  key={entry.specifier}
                  href={entry.href}
                  className="group rounded-xl border border-fd-border bg-fd-card p-4 transition-colors hover:border-fd-primary/45"
                >
                  <div className="flex items-center justify-between gap-2">
                    <code className="font-mono text-xs font-semibold text-fd-primary sm:text-sm">
                      {entry.specifier}
                    </code>
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
                        entry.stability === "Stable"
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "bg-amber-500/10 text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {entry.stability}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-fd-muted-foreground">
                    {entry.summary}
                  </p>
                </Link>
              ))}
            </div>

            <div className="mt-2 flex flex-wrap gap-3">
              <Link
                href="/docs/api/core"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-fd-primary hover:underline"
              >
                Browse Core Commands &amp; Branded IDs
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <span className="text-fd-muted-foreground">&middot;</span>
              <Link
                href="/docs/api"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-fd-primary hover:underline"
              >
                Explore All 7 Entry Points
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-fd-border bg-fd-card/60 py-12">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="max-w-xl space-y-2">
            <div className="flex items-center gap-2 font-semibold text-fd-foreground">
              <img src={withBasePath("/mark-light.svg")} alt="" className="h-5 w-5 dark:hidden" />
              <img
                src={withBasePath("/mark-dark.svg")}
                alt=""
                className="hidden h-5 w-5 dark:block"
              />
              <span>@honeybbq/teamspeak</span>
            </div>
            <p className="text-xs leading-relaxed text-fd-muted-foreground">
              Independent pure-TypeScript client implementation built from public documentation,
              open-source research, and network traffic observation. MIT Licensed. TeamSpeak is a
              registered trademark of TeamSpeak Systems, Inc.; this project is not affiliated with
              or endorsed by TeamSpeak Systems, Inc.
            </p>
          </div>
          <div className="flex flex-wrap gap-5 text-xs font-medium text-fd-muted-foreground">
            <Link href="/docs" className="hover:text-fd-foreground">
              Overview
            </Link>
            <Link href="/docs/guide" className="hover:text-fd-foreground">
              Guide
            </Link>
            <Link href="/docs/streams" className="hover:text-fd-foreground">
              Streams
            </Link>
            <Link href="/docs/serverquery" className="hover:text-fd-foreground">
              ServerQuery
            </Link>
            <Link href="/docs/api/client" className="hover:text-fd-foreground">
              Client API
            </Link>
            <Link href="/docs/api/core" className="hover:text-fd-foreground">
              Core API
            </Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
