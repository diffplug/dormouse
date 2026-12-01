# Dor Tools Scaffold

> - Owns `@dor-tools/scaffold`, the MIT helpers a Tool is built from: its dependency boundary and entry points.
> - The built-in Tools' use of it belongs to `docs/specs/dor-tools-suite.md`; its listener's audited rules to `docs/specs/security-local.md` → Local-file viewer.

## Package

**Must stay MIT, depending only on `@dor-tools/api` and Node built-ins**, so a Tool embeds no FSL code or third-party install. `dor-tools/scaffold/test/boundary.test.mjs` fails on another declared dependency, a license change, or an import from elsewhere.

| Entry point | Runs in | Holds |
|---|---|---|
| `server` | Node | the capability listener and its guard, the announcement and stop handler, body readers, file and path helpers, atomic replace, the share-refusing path resolver, the `dor tool --rehydrate` ask |
| `shared` | Node and a browser | HTTP errors and headers, path checks, HTML escaping, the announcement string, the save relay between the host's save request and a Tool's pages |
| `page` | a browser | the host's iframe theme |

- **Never let anything `shared` or `page` reaches import a `node:` module**: the website playground runs `shared` in a browser (`docs/specs/tutorial.md` → Playground filesystem). The boundary test walks both.
- **Must drop C0, DEL, and C1 controls from a title before writing it into `OSC 2`**, so a file name cannot write a terminal escape.
- **Must run `dor tool --rehydrate` only from an absolute `PATH` directory, and on Windows as the launcher does: the absolute `DORMOUSE_NODE` on `DORMOUSE_CLI_JS`, or nothing** (`docs/specs/dor-cli.md` → Bundling And PATH).
- **`lib` and the website must read it from source** (`WORKSPACE_SOURCES` in `scripts/workspace-sources.mjs`).

Source of truth: `dor-tools/scaffold/src/` (a module per entry point); `dor-tools/scaffold/package.json`.
