import { defineConfig, type Plugin } from "vite";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";
import { buildStampVitePlugin } from "../scripts/build-stamp.mjs";
import { workspaceSourceAliases } from "../scripts/workspace-sources.mjs";

/**
 * Applies `public/_redirects` in dev, the way the host does in production.
 *
 * That file is a deploy artifact: Vite copies it into the build and never
 * reads it, so `/docs` — which exists only as a redirect — answered 404 on the
 * dev server while working everywhere else. The header's own **Docs** link
 * pointed at it, so the entrypoint's only feedback loop was production.
 *
 * Reads the file per request rather than at startup, so editing a rule takes
 * effect without a restart, and handles only the `3xx` rules — the `200`
 * rewrite is the SPA fallback, which the dev server already does.
 */
function redirectsInDev(): Plugin {
  return {
    name: "dormouse-redirects-in-dev",
    apply: "serve",
    configureServer(server) {
      const file = path.resolve(import.meta.dirname, "public/_redirects");
      server.middlewares.use((req, res, next) => {
        const url = req.url?.split("?")[0];
        if (!url || !fs.existsSync(file)) return next();
        for (const line of fs.readFileSync(file, "utf8").split("\n")) {
          const [from, to, status] = line.trim().split(/\s+/);
          if (!from || from.startsWith("#") || !to) continue;
          const code = Number(status);
          if (!Number.isInteger(code) || code < 300 || code > 399) continue;
          if (from !== url) continue;
          res.statusCode = code;
          res.setHeader("location", to);
          res.end();
          return;
        }
        next();
      });
    },
  };
}

/**
 * `@standalone-latest`: the desktop update manifest, whose download links the
 * home page shows. The release writes it into `public/` so it is served as is
 * at `/standalone-latest.json`, and Vite's dev server warns on every import of
 * a `public/` file, so this hands it over as a module instead of an alias.
 */
function standaloneLatest(): Plugin {
  const file = path.resolve(import.meta.dirname, "public/standalone-latest.json");
  const id = "\0standalone-latest";
  return {
    name: "dormouse-standalone-latest",
    resolveId: (source) => (source === "@standalone-latest" ? id : null),
    load(loadId) {
      if (loadId !== id) return null;
      this.addWatchFile(file);
      return `export default ${fs.readFileSync(file, "utf8")};`;
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    mode === "test" ? null : reactRouter(),
    tailwindcss(),
    redirectsInDev(),
    standaloneLatest(),
    // Settings → About names the playground's build.
    buildStampVitePlugin({ host: "playground" }),
  ],
  resolve: {
    alias: {
      ...workspaceSourceAliases(),
      "ascii-splash-internal": path.resolve(
        import.meta.dirname,
        "node_modules/ascii-splash/dist",
      ),
      // ascii-splash's pattern registry statically imports PhotoPattern, which
      // statically imports `sharp`. The playground never builds a photo slot,
      // so keep the native module out of the bundle. See sharp-browser-stub.ts.
      sharp: path.resolve(import.meta.dirname, "src/lib/sharp-browser-stub.ts"),
    },
  },
  server: {
    host: true,
  },
  ssr: {
    // Bundle the xterm.js packages during SSR. Their package.json has
    // `main` (CJS) but no `exports` field, so Vite's SSR module runner
    // picks the CJS entry by default and `import { Terminal } from
    // "@xterm/xterm"` fails as a named-export error. Telling Vite to
    // bundle them forces it to use the `module` (ESM) entry instead.
    noExternal: ["@xterm/xterm", "@xterm/addon-fit"],
  },
}));
