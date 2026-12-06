import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { workspaceSourceAliases } from "../scripts/workspace-sources.mjs";

import { themeBootPlugin } from "./src/lib/themes/boot-paint-plugin.ts";
import { POCKET_PAINT_PROFILE } from "./src/remote/pocket-app/pocket-theme.ts";

// Second entry, separate from the main `lib` app (index.html): the standalone
// Pocket phone web app. Its HTML lives in `pocket/index.html` and pulls in
// `src/remote/pocket-app/main.tsx`; the build lands in `dist-pocket/` for the
// server to serve statically (docs/specs/pocket-app.md). It shares the full
// terminal UI (`MobileTerminalUi`/`MobileWall`) and the themeable design
// system with the main app, so it needs the same Tailwind + `--vscode-*`
// theme plumbing (`src/index.css`); the HTML shell carries the structural
// viewport rules inline.
export default defineConfig({
  plugins: [react(), tailwindcss(), themeBootPlugin(POCKET_PAINT_PROFILE)],
  root: fileURLToPath(new URL("./pocket", import.meta.url)),
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: workspaceSourceAliases(),
  },
  build: {
    rolldownOptions: {
      input: {
        pocket: fileURLToPath(new URL('./pocket/index.html', import.meta.url)),
        diagnostics: fileURLToPath(new URL('./pocket/diagnostics/index.html', import.meta.url)),
        open: fileURLToPath(new URL('./pocket/open/index.html', import.meta.url)),
      },
    },
    outDir: fileURLToPath(new URL("./dist-pocket", import.meta.url)),
    // Wipes `dist-pocket` every build, so nothing may be dropped in by hand:
    // the manifest and icons are checked-in source under `pocket/public/`,
    // which Vite copies verbatim.
    emptyOutDir: true,
  },
});
