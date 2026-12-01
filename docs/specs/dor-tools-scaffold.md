# Dor Tools Scaffold

> - Owns `@dor-tools/scaffold`, the MIT helpers a Tool is built from: its dependency boundary and entry points.
> - The built-in Tools' use of it belongs to `docs/specs/dor-tools-suite.md`; its listener's audited rules to `docs/specs/security-local.md` → Local-file viewer.

## Package

**Must stay MIT, depending only on `@dor-tools/api` and Node built-ins**, so a Tool embeds no FSL code or third-party install. `dor-tools/scaffold/test/boundary.test.mjs` pins this and the browser boundary below.

- **Never let anything the `shared` or `page` entry point reaches import a `node:` module**: `page` runs in a browser, and the website playground runs `shared` in one (`docs/specs/tutorial.md` → Playground filesystem).
- **Must drop C0, DEL, and C1 controls from a title before writing it into `OSC 2`**, so a file name cannot write a terminal escape.
- **Must run `dor tool --rehydrate` only from an absolute `PATH` directory, and on Windows as the launcher does: the absolute `DORMOUSE_NODE` on `DORMOUSE_CLI_JS`, or nothing** (`docs/specs/dor-cli.md` → Bundling And PATH).
- **`lib` and the website must read it from source** (`WORKSPACE_SOURCES` in `scripts/workspace-sources.mjs`).

Source of truth: `dor-tools/scaffold/src/` (a module per entry point); `dor-tools/scaffold/package.json`.
