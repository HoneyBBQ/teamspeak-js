import type { Metadata } from "next";
import { Provider } from "@/components/provider";
import { withBasePath } from "@/lib/shared";
import "./global.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://honeybbq.github.io"),
  title: {
    default: "teamspeak-js — Complete TeamSpeak 3 & 6 SDK for TypeScript",
    template: "%s | teamspeak-js",
  },
  description:
    "A complete TeamSpeak 3 and 6 client in pure TypeScript: bidirectional Opus voice, ServerQuery over TCP/SSH/WebQuery, TeamSpeak 6 screen share, and S3 file transfers. Zero native addons.",
  icons: {
    icon: withBasePath("/favicon.svg"),
    shortcut: withBasePath("/favicon.svg"),
  },
};

export default function Layout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="font-sans" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col antialiased selection:bg-fd-primary/20 selection:text-fd-primary">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
