import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build as viteBuild } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const ALLOWED_TOP_LEVEL = new Set([
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "dist",
  "package.json",
]);
const ALLOWED_DIST_EXTS = [".d.ts.map", ".d.ts", ".js.map", ".js"] as const;

function isBuildSource(file: string): boolean {
  return (
    file.endsWith(".ts") &&
    !file.endsWith(".test.ts") &&
    !file.endsWith(".typetest.ts") &&
    !file.includes("/testing/")
  );
}

function stripDistExtension(relWithinDist: string): string | undefined {
  for (const ext of ALLOWED_DIST_EXTS) {
    if (relWithinDist.endsWith(ext)) return relWithinDist.slice(0, -ext.length);
  }
  return undefined;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function runBin(cmd: string, args: readonly string[], cwd: string = REPO_ROOT): string {
  return execFileSync(cmd, [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

describe(
  "Packaging, browser bundling, Node #web-fetch, and Star DAG seam",
  { timeout: 120_000 },
  () => {
    let workDir: string;
    let tarballPath: string;
    let unpackedDir: string;

    beforeAll(() => {
      workDir = mkdtempSync(join(tmpdir(), "teamspeak-packaging-seam-"));
      // Plant a stale orphan artifact in dist/ before building to prove `pnpm build`
      // wipes dist/ cleanly and never packs orphaned compiled files from prior runs.
      const staleCanary = join(REPO_ROOT, "dist/__stale_orphan_canary__.d.ts");
      mkdirSync(join(REPO_ROOT, "dist"), { recursive: true });
      writeFileSync(
        staleCanary,
        'import type { Writable } from "node:stream";\nexport type StaleCanary = Writable;\n',
      );
      try {
        runBin("pnpm", ["build"]);
      } finally {
        rmSync(staleCanary, { force: true });
      }
      const packDir = join(workDir, "packs");
      mkdirSync(packDir, { recursive: true });
      runBin("pnpm", ["pack", "--pack-destination", packDir]);
      const tgz = readdirSync(packDir).find((name) => name.endsWith(".tgz"));
      if (tgz === undefined) throw new Error("pnpm pack emitted no .tgz archive");
      tarballPath = join(packDir, tgz);
      unpackedDir = join(workDir, "unpacked");
      mkdirSync(unpackedDir, { recursive: true });
      runBin("tar", ["-xzf", tarballPath, "-C", unpackedDir, "--strip-components=1"]);
    });

    afterAll(() => {
      rmSync(workDir, { recursive: true, force: true });
    });

    it("packs only the published whitelist (no src/, no tests, no dist/docs, no orphan dist files, no werift)", () => {
      const tarList = runBin("tar", ["-tzf", tarballPath]).trim().split("\n").filter(Boolean);
      const srcRootPrefix = `${join(REPO_ROOT, "src")}/`;
      const expectedBuildStems = new Set(
        walkFiles(join(REPO_ROOT, "src"))
          .filter(isBuildSource)
          .map((file) => file.slice(srcRootPrefix.length, -".ts".length)),
      );
      expect(expectedBuildStems.size).toBeGreaterThan(0);

      const unexpectedDistEntries: string[] = [];
      const packedDistJsStems = new Set<string>();
      const packedDistDtsStems = new Set<string>();

      expect(tarList.length).toBeGreaterThan(0);
      for (const entry of tarList) {
        expect(entry.startsWith("package/")).toBe(true);
        const rel = entry.slice("package/".length);
        const top = rel.split("/")[0]!;
        expect(ALLOWED_TOP_LEVEL.has(top)).toBe(true);
        expect(rel).not.toMatch(/^src\//);
        expect(rel).not.toMatch(/^dist\/docs(?:\/|$)/);
        expect(rel).not.toMatch(/\.test\./);
        expect(rel).not.toMatch(/\.typetest\./);

        if (rel.startsWith("dist/")) {
          const withinDist = rel.slice("dist/".length);
          const stem = stripDistExtension(withinDist);
          if (stem === undefined || !expectedBuildStems.has(stem)) {
            unexpectedDistEntries.push(rel);
          } else if (withinDist.endsWith(".js")) {
            packedDistJsStems.add(stem);
          } else if (withinDist.endsWith(".d.ts")) {
            packedDistDtsStems.add(stem);
          }
        }
      }

      expect(unexpectedDistEntries).toEqual([]);
      expect([...packedDistJsStems].sort()).toEqual([...expectedBuildStems].sort());
      expect([...packedDistDtsStems].sort()).toEqual([...expectedBuildStems].sort());

      const dtsNodeStreamImports: string[] = [];
      for (const dts of walkFiles(join(unpackedDir, "dist")).filter((f) => f.endsWith(".d.ts"))) {
        const codeOnly = readFileSync(dts, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        if (/["']node:stream["']/.test(codeOnly)) {
          dtsNodeStreamImports.push(dts.slice(unpackedDir.length + 1));
        }
      }
      expect(dtsNodeStreamImports).toEqual([]);

      expect(existsSync(join(unpackedDir, "LICENSE"))).toBe(true);
      expect(existsSync(join(unpackedDir, "README.md"))).toBe(true);
      expect(existsSync(join(unpackedDir, "THIRD_PARTY_NOTICES.md"))).toBe(true);
      expect(existsSync(join(unpackedDir, "dist/core/index.js"))).toBe(true);
      expect(existsSync(join(unpackedDir, "dist/docs"))).toBe(false);
      expect(existsSync(join(unpackedDir, "src"))).toBe(false);

      const packedPkg = JSON.parse(readFileSync(join(unpackedDir, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        imports?: Record<string, unknown>;
        exports?: Record<string, unknown>;
      };
      expect(packedPkg.dependencies?.["werift"]).toBeUndefined();
      expect(packedPkg.devDependencies?.["werift"]).toBeUndefined();
      expect(Object.keys(packedPkg.exports ?? {}).sort()).toEqual([
        ".",
        "./client",
        "./file/classic",
        "./file/s3",
        "./package.json",
        "./query",
        "./stream",
        "./versions",
      ]);
      expect(Object.keys(packedPkg.imports ?? {}).sort()).toEqual([
        "#file-dialer",
        "#ssh-connect",
        "#tcp-connect",
        "#web-fetch",
      ]);
    });

    it("passes publint --strict and attw --profile esm-only on the packed tarball", () => {
      runBin("pnpm", ["exec", "publint", "--strict", tarballPath]);
      runBin("pnpm", ["exec", "attw", "--profile", "esm-only", tarballPath]);
    });

    it("compiles the strict TypeScript consumer (skipLibCheck: false) against the unpacked tarball", () => {
      const consumerDir = join(workDir, "consumer");
      mkdirSync(join(consumerDir, "node_modules/@honeybbq"), { recursive: true });
      cpSync(join(REPO_ROOT, "test/types/index.ts"), join(consumerDir, "index.ts"));
      cpSync(join(REPO_ROOT, "test/types/tsconfig.json"), join(consumerDir, "tsconfig.json"));
      cpSync(unpackedDir, join(consumerDir, "node_modules/@honeybbq/teamspeak"), {
        recursive: true,
      });
      symlinkSync(
        join(REPO_ROOT, "node_modules/@noble"),
        join(consumerDir, "node_modules/@noble"),
        "dir",
      );
      symlinkSync(
        join(REPO_ROOT, "node_modules/@types"),
        join(consumerDir, "node_modules/@types"),
        "dir",
      );

      runBin("pnpm", ["exec", "tsc", "-p", join(consumerDir, "tsconfig.json")]);
    });

    it("bundles browser-safe entry points with Vite/Rolldown with 0 node:* imports, 0 Buffer, and 0 warnings", async () => {
      const bundleProject = join(workDir, "browser-app");
      mkdirSync(join(bundleProject, "node_modules/@honeybbq"), { recursive: true });
      cpSync(unpackedDir, join(bundleProject, "node_modules/@honeybbq/teamspeak"), {
        recursive: true,
      });
      symlinkSync(
        join(REPO_ROOT, "node_modules/@noble"),
        join(bundleProject, "node_modules/@noble"),
        "dir",
      );

      const entryFile = join(bundleProject, "entry.mjs");
      writeFileSync(
        entryFile,
        `
import { asChannelID, escape, ChannelTree, fromNodeWritable } from "@honeybbq/teamspeak";
import { QueryClient, webQuery } from "@honeybbq/teamspeak/query";
import { FileTransfer, uploadFile, downloadFile } from "@honeybbq/teamspeak/file/classic";
import { S3Files, uploadS3FileData, downloadS3FileData } from "@honeybbq/teamspeak/file/s3";
import { Streams } from "@honeybbq/teamspeak/stream";
import { Windows_3_X_X_5680278000 } from "@honeybbq/teamspeak/versions";

export function exerciseBrowserBundle(customDialer) {
  const query = new QueryClient({
    transport: webQuery({ url: "https://example.invalid/query", apiKey: "k" }),
  });
  const ft = new FileTransfer(query, { host: "127.0.0.1", dialer: customDialer });
  return {
    cid: asChannelID(1n),
    escaped: escape("hello world"),
    tree: new ChannelTree(),
    fromNodeWritable,
    query,
    ft,
    uploadFile,
    downloadFile,
    S3Files,
    uploadS3FileData,
    downloadS3FileData,
    Streams,
    version: Windows_3_X_X_5680278000.version,
  };
}
`,
      );

      const warnings: string[] = [];
      const outDir = join(bundleProject, "dist");
      const result = await viteBuild({
        root: bundleProject,
        logLevel: "silent",
        resolve: {
          conditions: ["browser", "module", "import", "default"],
        },
        build: {
          outDir,
          minify: false,
          target: "es2022",
          lib: {
            entry: entryFile,
            formats: ["es"],
            fileName: () => "bundle.js",
          },
          rolldownOptions: {
            onLog(level, log) {
              if (level === "warn") warnings.push(`${log.code ?? "WARN"}: ${log.message}`);
            },
          },
        },
      });

      const outputs = Array.isArray(result) ? result : [result];
      expect(outputs.length).toBeGreaterThan(0);
      expect(warnings).toEqual([]);

      const bundleCode = readFileSync(join(outDir, "bundle.js"), "utf8");
      const bundleCodeWithoutComments = bundleCode
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(bundleCode.length).toBeGreaterThan(0);
      expect(bundleCodeWithoutComments).not.toMatch(/["']node:/);
      expect(bundleCodeWithoutComments).not.toMatch(/\bBuffer\b/);
      expect(bundleCodeWithoutComments).not.toMatch(/from\s+["']ssh2["']/);
    });

    it("resolves #web-fetch to node-web-fetch on Node and talks to local HTTP WebQuery", async () => {
      const pkgUrl = pathToFileURL(join(unpackedDir, "dist/query/web.js")).href;
      const resolved = import.meta.resolve("#web-fetch", pkgUrl);
      expect(resolved).toMatch(/\/dist\/query\/node-web-fetch\.js$/);

      // Verify Node's built-in undici fetch blocks WebQuery's default port 10080
      // as a Fetch bad-port, whereas Node #web-fetch uses node:http and is not
      // blocked by Fetch bad-port restrictions.
      const nodeWebFetchCode = readFileSync(
        join(unpackedDir, "dist/query/node-web-fetch.js"),
        "utf8",
      );
      expect(nodeWebFetchCode).toContain('"node:http"');
      expect(nodeWebFetchCode).toContain('"node:https"');
      const undiciErr = await globalThis
        .fetch("http://127.0.0.1:10080/1/version", { signal: AbortSignal.timeout(500) })
        .then(
          () => undefined,
          (err: unknown) => err,
        );
      expect(undiciErr).toBeInstanceOf(Error);
      const cause = (undiciErr as Error & { cause?: unknown }).cause;
      const causeText = cause instanceof Error ? cause.message : "";
      expect(`${(undiciErr as Error).message} ${causeText}`).toMatch(/bad port/i);

      const { defaultWebFetch } = (await import(resolved)) as {
        defaultWebFetch: typeof globalThis.fetch;
      };
      const port10080Outcome = await defaultWebFetch("http://127.0.0.1:10080/1/version", {
        method: "POST",
        signal: AbortSignal.timeout(500),
      }).then(
        (res) => ({ ok: true as const, status: res.status }),
        (err: unknown) => ({ ok: false as const, text: String(err) }),
      );
      if (!port10080Outcome.ok) {
        expect(port10080Outcome.text).not.toMatch(/bad port/i);
      }

      // Also verify defaultWebFetch works end-to-end against a local HTTP WebQuery server.
      const answers: Record<string, unknown[]> = {
        version: [{ version: "6.0.0-beta14", build: "1", platform: "Linux" }],
        whoami: [
          { virtualserver_status: "online", client_id: "1", client_nickname: "serveradmin" },
        ],
      };
      const server: Server = createServer((req, res) => {
        const name = (req.url ?? "").split("/").pop() ?? "";
        req.resume();
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ body: answers[name] ?? [], status: { code: 0, message: "ok" } }));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const port = (server.address() as AddressInfo).port;
        const client = new QueryClient({
          transport: webQuery({ url: `http://127.0.0.1:${port}`, apiKey: "seam-key" }),
        });
        try {
          await client.connect();
          expect(client.serverFamily).toBe("ts6");
        } finally {
          await client.disconnect().catch(() => {});
        }
      } finally {
        const closed = once(server, "close");
        server.close();
        await closed;
      }
    });

    it("enforces Depth-1 Star DAG, zero @experimental in stable APIs, and zero node:*/Buffer in runtime-agnostic entries", () => {
      const subpaths: ReadonlyArray<{
        readonly name: string;
        readonly dir: string;
        readonly pkg: string;
      }> = [
        { name: "client", dir: "src/client", pkg: "@honeybbq/teamspeak/client" },
        { name: "query", dir: "src/query", pkg: "@honeybbq/teamspeak/query" },
        { name: "file/classic", dir: "src/file/classic", pkg: "@honeybbq/teamspeak/file/classic" },
        { name: "file/s3", dir: "src/file/s3", pkg: "@honeybbq/teamspeak/file/s3" },
        { name: "stream", dir: "src/stream", pkg: "@honeybbq/teamspeak/stream" },
        { name: "versions", dir: "src/versions", pkg: "@honeybbq/teamspeak/versions" },
      ];

      const isProdSource = (file: string): boolean =>
        file.endsWith(".ts") &&
        !file.endsWith(".test.ts") &&
        !file.endsWith(".typetest.ts") &&
        !file.includes("/testing/");

      const importSpecifiers = (source: string): string[] => {
        const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
        return [
          ...[...code.matchAll(/\b(?:import|export)\b[^"']*?\bfrom\s+["']([^"']+)["']/g)].map(
            (m) => m[1]!,
          ),
          ...[...code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!),
        ];
      };

      // 1. Depth-1 Star DAG: 0 cross-imports among the 6 non-core subpaths,
      //    and core must not import any non-core subpath.
      const violations: string[] = [];
      for (const file of walkFiles(join(REPO_ROOT, "src/core")).filter(isProdSource)) {
        const rel = file.slice(REPO_ROOT.length + 1);
        for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
          if (spec.startsWith("@honeybbq/teamspeak/")) {
            violations.push(`${rel} imports ${spec}`);
          }
          if (spec.startsWith(".")) {
            const target = resolve(file, "..", spec).slice(REPO_ROOT.length + 1);
            if (!target.startsWith("src/core/"))
              violations.push(`${rel} imports ${spec} (${target})`);
          }
        }
      }

      for (const sub of subpaths) {
        const peers = subpaths.filter((p) => p.name !== sub.name);
        for (const file of walkFiles(join(REPO_ROOT, sub.dir)).filter(isProdSource)) {
          const rel = file.slice(REPO_ROOT.length + 1);
          for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
            for (const peer of peers) {
              if (spec === peer.pkg || spec.startsWith(`${peer.pkg}/`)) {
                violations.push(`${rel} cross-imports peer ${spec}`);
              }
            }
            if (spec.startsWith(".")) {
              const target = resolve(file, "..", spec).slice(REPO_ROOT.length + 1);
              for (const peer of peers) {
                if (target.startsWith(`${peer.dir}/`) || target === peer.dir) {
                  violations.push(`${rel} cross-imports peer ${spec} (${target})`);
                }
              }
            }
          }
        }
      }
      expect(violations).toEqual([]);

      // 2. Zero @experimental markers in 1.0 Stable API reports.
      for (const report of ["api/core.api.md", "api/client.api.md", "api/file-classic.api.md"]) {
        const content = readFileSync(join(REPO_ROOT, report), "utf8");
        expect(content, `${report} must contain zero @experimental symbols`).not.toMatch(
          /@experimental\b/,
        );
      }

      // 3. Zero node:* imports and zero Buffer identifiers in src/core/, src/file/s3/, src/stream/.
      const runtimeLeaks: string[] = [];
      for (const dir of ["src/core", "src/file/s3", "src/stream"]) {
        for (const file of walkFiles(join(REPO_ROOT, dir)).filter(isProdSource)) {
          const rel = file.slice(REPO_ROOT.length + 1);
          const text = readFileSync(file, "utf8");
          for (const spec of importSpecifiers(text)) {
            if (spec.startsWith("node:")) runtimeLeaks.push(`${rel} imports ${spec}`);
          }
          // Strip line and block comments before checking for Buffer identifiers.
          const codeOnly = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
          if (/\bBuffer\b/.test(codeOnly)) runtimeLeaks.push(`${rel} references Buffer`);
        }
      }
      expect(runtimeLeaks).toEqual([]);
    });
  },
);
