import type { Config } from "@react-router/dev/config";
import { DOCS_PAGES } from "./src/lib/docs-pages.ts";

export default {
  appDirectory: "src",
  buildDirectory: "dist",
  ssr: false,
  prerender() {
    return [
      "/",
      "/playground",
      "/playground/desktop",
      "/playground/pocket",
      "/pocket",
      "/privacy",
      "/subscribed",
      "/terms",
      // The catch-all route, moved to dist/404.html by the postbuild step.
      "/404",
      ...DOCS_PAGES.map((page) => page.path),
    ];
  },
} satisfies Config;
