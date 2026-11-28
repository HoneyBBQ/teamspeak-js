import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { appName, gitConfig, packageVersion, withBasePath } from "./shared";

const shortVersion = packageVersion.includes("-")
  ? `v${packageVersion.split("-")[0]}`
  : `v${packageVersion}`;

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <span className="inline-flex items-center gap-2.5 font-semibold tracking-tight">
          <img
            src={withBasePath("/mark-light.svg")}
            alt=""
            width={24}
            height={24}
            className="h-6 w-6 dark:hidden"
          />
          <img
            src={withBasePath("/mark-dark.svg")}
            alt=""
            width={24}
            height={24}
            className="hidden h-6 w-6 dark:block"
          />
          <span>{appName}</span>
          <span className="rounded-full border border-fd-primary/30 bg-fd-primary/10 px-2 py-0.5 text-[11px] font-medium text-fd-primary">
            {shortVersion}
          </span>
        </span>
      ),
    },
    links: [
      {
        text: "Docs",
        url: "/docs",
        active: "url",
      },
      {
        text: "Guide",
        url: "/docs/guide",
      },
      {
        text: "Streams",
        url: "/docs/streams",
      },
      {
        text: "ServerQuery",
        url: "/docs/serverquery",
      },
      {
        text: "API Reference",
        url: "/docs/api",
        active: "nested-url",
      },
    ],
    githubUrl: `https://github.com/${gitConfig.user}/${gitConfig.repo}`,
  };
}
