import fs from "node:fs";
import path from "node:path";

const WEBSITE_ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(WEBSITE_ROOT, "..");
const OUT_DIR = path.join(WEBSITE_ROOT, "out");
const DIST_DOCS = path.join(REPO_ROOT, "dist/docs");

fs.rmSync(DIST_DOCS, { recursive: true, force: true });
fs.cpSync(OUT_DIR, DIST_DOCS, { recursive: true });
fs.writeFileSync(path.join(DIST_DOCS, ".nojekyll"), "", "utf8");

function writeRedirect(relFile, targetRelUrl) {
  const full = path.join(DIST_DOCS, relFile);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="refresh" content="0; url=${targetRelUrl}" />
  <link rel="canonical" href="${targetRelUrl}" />
  <title>Redirecting…</title>
  <script>location.replace(${JSON.stringify(targetRelUrl)} + location.hash);</script>
</head>
<body>
  <p>Redirecting to <a href="${targetRelUrl}">${targetRelUrl}</a>…</p>
</body>
</html>
`;
  fs.writeFileSync(full, html, "utf8");
}

// Preserve legacy TypeDoc document & module URLs so existing external links redirect cleanly
const LEGACY_DOC_REDIRECTS = {
  "documents/guide.html": "../docs/guide/",
  "documents/configuration.html": "../docs/configuration/",
  "documents/streams.html": "../docs/streams/",
  "documents/serverquery.html": "../docs/serverquery/",
  "documents/flood-control.html": "../docs/flood-control/",
  "documents/design.html": "../docs/design/",
  "documents/compatibility.html": "../docs/compatibility/",
  "documents/architecture.html": "../docs/architecture/",
  "documents/migrating-to-1.0.html": "../docs/migrating-to-1-0/",
  "documents/voice-protocol-responses.html": "../docs/measurements/voice-protocol-responses/",
  "documents/serverquery-responses.html": "../docs/measurements/serverquery-responses/",
  "modules/_honeybbq_teamspeak.html": "../docs/api/core/",
  "modules/_honeybbq_teamspeak_client.html": "../docs/api/client/",
  "modules/_honeybbq_teamspeak_query.html": "../docs/api/query/",
  "modules/_honeybbq_teamspeak_file_classic.html": "../docs/api/file-classic/",
  "modules/_honeybbq_teamspeak_file_s3.html": "../docs/api/file-s3/",
  "modules/_honeybbq_teamspeak_stream.html": "../docs/api/stream/",
  "modules/_honeybbq_teamspeak_versions.html": "../docs/api/versions/",
};

for (const [legacyPath, targetUrl] of Object.entries(LEGACY_DOC_REDIRECTS)) {
  writeRedirect(legacyPath, targetUrl);
}

console.log(
  `Copied static Fumadocs build to dist/docs with .nojekyll and ${Object.keys(LEGACY_DOC_REDIRECTS).length} legacy redirects.`,
);
