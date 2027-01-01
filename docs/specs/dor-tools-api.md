# Dor Tools API

> - See `docs/specs/glossary.md` for Session / Pane vocabulary.
> - Owns `@dor-tools/api`, the MIT package that Tools and their hosts share for the Tool integration protocol: its license and dependency boundary, versioning, entry points, and consumers. The wire rules it implements belong to `docs/specs/dor-tool.md` → OSC 367, Unsaved changes, Closing unsaved Tools, and Document navigation.

## Package

**Must stay MIT with no runtime dependencies, importing only its own modules**, so a Tool or a third-party host can embed it without FSL code or a transitive install. `dor-tools/api/test/boundary.test.mjs` fails on a declared dependency, a license change, or an import leaving `src`.

**Must give it the protocol's version and changelog** (`dor-tools/api/CHANGELOG.md`), by semantic versioning, apart from the one version and changelog `@dor-tools/scaffold` and `@dor-tools/suite` share. New host capabilities land here, in the host, and in `docs/specs/dor-tool.md` together, one per change.

| Entry point | Tool side | Host side |
|---|---|---|
| `osc` | an encoder per verb taking the run's key last, throwing on a value the host would ignore or an invalid key; a reader of the `rehydrate` parameter its page's first request carries; the save reply's encoder | the live-key check (`keyedToolContent`); a parser per verb; the first load's `rehydrate` URL, built from the kept state and the fragment, and its bare form; the save request's body and the reply's parser |
| `chats` | the chat command's request parser | the reply's parser, dropping an invalid chat or message alone; `dor` runs it (`docs/specs/chat.md` -> "Tool owners") |

- **The host (`lib`) must reach the package from source**, since no host build compiles the package first; `WORKSPACE_SOURCES` in `scripts/workspace-sources.mjs` maps it.
- `@dor-tools/scaffold` (`docs/specs/dor-tools-scaffold.md`) and `@dor-tools/suite` (`docs/specs/dor-tools-suite.md` → Packaging) speak the protocol through it.

Source of truth: `dor-tools/api/src/` (a module per entry point); `dor-tools/api/package.json`.

## Future

**Scope: dor-tools-api** — additions to 1.x, in order.

- **New host capabilities**, each carrying its wire, library, and host halves: Tool preferences the host stores, Pane header buttons, and the like.
- **Theme through the library.** A subscription to the host's iframe theme (`docs/specs/theme.md` → Tool iframe themes), which today reaches Tools only through the proxy shim.
