"use client";

import { useState } from "react";
import { Check, Copy, Moon, Sun, Terminal } from "lucide-react";
import { useTheme } from "next-themes";

const managers = [
  { id: "npm", label: "npm", cmd: "npm install @honeybbq/teamspeak" },
  { id: "pnpm", label: "pnpm", cmd: "pnpm add @honeybbq/teamspeak" },
  { id: "yarn", label: "yarn", cmd: "yarn add @honeybbq/teamspeak" },
  { id: "bun", label: "bun", cmd: "bun add @honeybbq/teamspeak" },
] as const;

export function InstallCommand() {
  const [active, setActive] = useState<(typeof managers)[number]["id"]>("npm");
  const [copied, setCopied] = useState(false);

  const current = managers.find((m) => m.id === active) ?? managers[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(current.cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  return (
    <div className="w-full max-w-xl overflow-hidden rounded-xl border border-fd-border bg-fd-card/90 shadow-lg shadow-black/5 backdrop-blur-md dark:shadow-black/30">
      <div className="flex items-center justify-between border-b border-fd-border px-3 py-2">
        <div className="flex items-center gap-1">
          <Terminal className="mr-1.5 h-3.5 w-3.5 text-fd-primary" />
          {managers.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setActive(m.id)}
              className={`rounded-md px-2.5 py-1 font-mono text-xs font-medium transition-colors ${
                active === m.id
                  ? "bg-fd-primary/15 text-fd-primary"
                  : "text-fd-muted-foreground hover:bg-fd-muted hover:text-fd-foreground"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="hidden font-mono text-[11px] text-fd-muted-foreground sm:inline">
          Node.js &ge; 22.12 &middot; ESM
        </span>
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-3.5 font-mono text-sm">
        <div className="flex items-center gap-2.5 overflow-x-auto whitespace-nowrap">
          <span className="select-none text-fd-primary">$</span>
          <code className="text-fd-foreground">{current.cmd}</code>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy install command"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-fd-border bg-fd-background text-fd-muted-foreground transition-colors hover:border-fd-primary/40 hover:text-fd-foreground"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-emerald-500" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}

export function HeroThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();

  return (
    <button
      type="button"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      className="inline-flex items-center gap-1.5 rounded-full border border-fd-border bg-fd-card/80 px-3 py-1 text-xs font-medium text-fd-muted-foreground transition-colors hover:border-fd-primary/40 hover:text-fd-foreground"
      aria-label="Toggle color theme"
    >
      <Sun className="h-3.5 w-3.5 dark:hidden" />
      <Moon className="hidden h-3.5 w-3.5 dark:block" />
      <span className="dark:hidden">Light theme</span>
      <span className="hidden dark:inline">Dark theme</span>
    </button>
  );
}
