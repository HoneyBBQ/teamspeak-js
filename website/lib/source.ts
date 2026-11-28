import { createElement } from "react";
import { llms, loader, type LoaderPlugin } from "fumadocs-core/source";
import { docsRoute, withBasePath } from "./shared";
import { defineDocs } from "fumadocs-mdx/macro";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";

const optionalString = pageSchema.shape.description;

const extendedPageSchema = pageSchema.extend({
  status: optionalString,
  sidebarTitle: optionalString,
  sourcePath: optionalString,
});

const extendedMetaSchema = metaSchema.extend({
  status: metaSchema.shape.description,
});

function renderSidebarBadge(status: string) {
  const normalized = status.toLowerCase().replace(/^@/, "");
  if (normalized === "experimental") {
    return createElement(
      "span",
      {
        className:
          "ml-auto shrink-0 rounded-full border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-amber-600 dark:text-amber-400",
      },
      "experimental",
    );
  }
  return createElement(
    "span",
    {
      className:
        "ml-auto shrink-0 rounded-full border border-fd-primary/25 bg-fd-primary/10 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-fd-primary",
    },
    status,
  );
}

function sidebarBadgesAndTitlesPlugin(): LoaderPlugin {
  return {
    name: "teamspeak:sidebar-badges",
    transformPageTree: {
      file(node, filePath) {
        if (!filePath) return node;
        const file = this.storage.read(filePath);
        if (file?.format !== "page") return node;
        const data = file.data as { status?: string; sidebarTitle?: string };
        const label = data.sidebarTitle ?? node.name;
        if (data.status) {
          node.name = createElement(
            "span",
            { className: "flex w-full min-w-0 items-center justify-between gap-1.5" },
            createElement("span", { className: "truncate" }, label),
            renderSidebarBadge(data.status),
          );
        } else if (data.sidebarTitle) {
          node.name = data.sidebarTitle;
        }
        return node;
      },
      folder(node, _folderPath, metaPath) {
        const refMeta = metaPath ?? node.$ref?.meta;
        const meta = refMeta ? this.storage.read(refMeta) : undefined;
        if (meta?.format !== "meta") return node;
        const data = meta.data as { status?: string };
        if (data.status) {
          node.name = createElement(
            "span",
            { className: "flex w-full min-w-0 items-center justify-between gap-1.5" },
            createElement("span", { className: "truncate" }, node.name),
            renderSidebarBadge(data.status),
          );
        }
        return node;
      },
    },
  };
}

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    schema: extendedPageSchema,
    postprocess: {
      includeProcessedMarkdown: true,
    },
  },
  meta: {
    schema: extendedMetaSchema,
  },
});

export const source = loader({
  baseUrl: docsRoute,
  source: docs.toFumadocsSource(),
  plugins: [sidebarBadgesAndTitlesPlugin()],
});

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title} (${withBasePath(page.url)})

${await page.data.getText("processed")}`,
  renderUrl: (item) =>
    /^\/.*\.(md|txt)$/.test(item.url)
      ? withBasePath(`/llms.mdx${item.url}`)
      : withBasePath(item.url),
});
