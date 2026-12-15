# Dor Tools Scaffold

> - Owns `@dor-tools/scaffold`, the MIT helpers a Tool is built from: its dependency boundary and entry points.
> - The built-in Tools' use of it belongs to `docs/specs/dor-tools-suite.md`; its listener's audited rules to `docs/specs/security-local.md` → Local-file viewer.

## Package

**Must stay MIT, depending only on `@dor-tools/api` and Node built-ins**, so a Tool embeds no FSL code or third-party install. `dor-tools/scaffold/test/boundary.test.mjs` pins this and the browser boundary below.

- **Never let anything the `shared`, `internal`, or `page` entry point reaches import a `node:` module**: `page` runs in a browser, and the website playground runs the other two in one (`docs/specs/tutorial.md` → Playground filesystem).
- **Must keep `internal` to what `@dor-tools/suite` and Dormouse share**: it and `page` are outside the version's promise, and every other entry point exports only what a Tool may rely on.
- **Must drop C0, DEL, and C1 controls from a title before writing it into `OSC 2`**, so a file name cannot write a terminal escape.
- **Must write a Tool's messages only to its controlling terminal, under the run's key from `DOR_TOOL_KEY`, never its standard output** (`tellHost`; `docs/specs/dor-tool.md` → OSC 367), and nothing without a valid key or a terminal. **Must take `DOR_TOOL_KEY` out of the environment when the server entry loads**, so no program the Tool starts inherits it.
- **`lib` and the website must read it from source** (`WORKSPACE_SOURCES` in `scripts/workspace-sources.mjs`).

Source of truth: `dor-tools/scaffold/src/` (a module per entry point); `dor-tools/scaffold/package.json`.
