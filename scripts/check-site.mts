/**
 * Fails when the built Fumadocs site leaves out an entry point, a long-form
 * guide page, its stylesheets, search/LLM indexes, or legacy TypeDoc redirects.
 *
 * Run `pnpm docs:build` first, or use `pnpm check:site`, which does.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve("website/out");
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  name: string;
  exports: Record<string, string>;
};

const problems: string[] = [];

function checkNonEmpty(relPath: string, description: string): void {
  const full = resolve(root, relPath);
  if (!existsSync(full) || statSync(full).size === 0) {
    problems.push(`${description} is missing or empty (${relPath}).`);
  }
}

checkNonEmpty("index.html", "Home page");
if (!existsSync(resolve(root, ".nojekyll"))) {
  problems.push("website/out/.nojekyll is missing (required so GitHub Pages serves _next/).");
}
checkNonEmpty("api/search.json", "Static search index");
checkNonEmpty("llms.txt", "llms.txt index");
checkNonEmpty("llms-full.txt", "llms-full.txt corpus");

const nextStatic = resolve(root, "_next/static");
if (!existsSync(nextStatic)) {
  problems.push("website/out/_next/static is missing.");
} else {
  const cssFiles = readdirSync(nextStatic, { recursive: true, encoding: "utf8" }).filter((f) =>
    f.endsWith(".css"),
  );
  if (cssFiles.length === 0) {
    problems.push("No compiled CSS stylesheet found under website/out/_next/static.");
  }
}

const ENTRY_SLUGS: Record<string, string> = {
  ".": "core",
  "./client": "client",
  "./query": "query",
  "./file/classic": "file-classic",
  "./file/s3": "file-s3",
  "./stream": "stream",
  "./versions": "versions",
};

const legacyModuleSlug = (name: string): string => name.replace(/[^A-Za-z0-9]/g, "_");

for (const subpath of Object.keys(pkg.exports)) {
  if (subpath === "./package.json") continue;
  const slug = ENTRY_SLUGS[subpath];
  const modName = subpath === "." ? pkg.name : `${pkg.name}/${subpath.slice(2)}`;
  if (slug === undefined) {
    problems.push(`${modName} (${subpath}) has no mapping in scripts/check-site.mts.`);
    continue;
  }
  const apiPage = `docs/api/${slug}/index.html`;
  checkNonEmpty(apiPage, `API module page for ${modName}`);

  const legacyPage = `modules/${legacyModuleSlug(modName)}.html`;
  checkNonEmpty(legacyPage, `Legacy module redirect for ${modName}`);
}

const DOC_ROUTE_MAP: Record<string, string> = {
  "migrating-to-1.0.md": "docs/migrating-to-1-0/index.html",
  "voice-protocol-responses.md": "docs/measurements/voice-protocol-responses/index.html",
  "serverquery-responses.md": "docs/measurements/serverquery-responses/index.html",
};

for (const file of readdirSync("docs").filter((f) => f.endsWith(".md"))) {
  const page = DOC_ROUTE_MAP[file] ?? `docs/${file.replace(/\.md$/, "")}/index.html`;
  checkNonEmpty(page, `Rendered guide page for docs/${file}`);

  const legacyRedirect = `documents/${file.replace(/\.md$/, ".html")}`;
  checkNonEmpty(legacyRedirect, `Legacy document redirect for docs/${file}`);
}

for (const expSlug of ["stream", "query", "file-s3"]) {
  const full = resolve(root, `docs/api/${expSlug}/index.html`);
  if (existsSync(full)) {
    const html = readFileSync(full, "utf8");
    if (!html.includes("@experimental")) {
      problems.push(`docs/api/${expSlug}/index.html does not carry an @experimental badge.`);
    }
  }
}

if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
console.log(
  "Fumadocs site verified: all entry points, docs/ pages, search/LLM indexes, and legacy redirects are present.",
);
