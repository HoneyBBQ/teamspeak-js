import { createGetUrl } from "fumadocs-core/source";
import { packageVersion } from "./version.generated";

export { packageVersion };
export const appName = "teamspeak-js";
export const packageName = "@honeybbq/teamspeak";
export const docsRoute = "/docs";
export const docsImageRoute = "/og/docs";

export const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

export function withBasePath(pathname: string): string {
  if (!basePath || !pathname.startsWith("/")) return pathname;
  if (pathname === basePath || pathname.startsWith(`${basePath}/`)) return pathname;
  return `${basePath}${pathname}`;
}

export const gitConfig = {
  user: "HoneyBBQ",
  repo: "teamspeak-js",
  branch: "main",
};

const getImageUrl = createGetUrl(docsImageRoute);

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.png"];
  return { segments, url: getImageUrl(segments, page.locale) };
}
