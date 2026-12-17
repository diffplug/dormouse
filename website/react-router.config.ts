import type { Config } from "@react-router/dev/config";
import { DOCS_PAGES } from "./src/lib/docs-pages.ts";

export default {
  appDirectory: "src",
  buildDirectory: "dist",
  ssr: false,
  // Hands Vite's dependency scan the client entry and every route. Without it
  // the scan has no entry (there is no index.html), so the first page load
  // discovers every dependency, re-optimizes, and reloads mid-load.
  future: { unstable_optimizeDeps: true },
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
      "/tools",
      // The catch-all route, moved to dist/404.html by the postbuild step.
      "/404",
      ...DOCS_PAGES.map((page) => page.path),
    ];
  },
} satisfies Config;
