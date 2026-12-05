# Dor Tools API

> - See `docs/specs/glossary.md` for Session / Pane vocabulary.
> - Owns `@dor-tools/api`, the MIT package that Tools and their hosts share for the Tool integration protocol: its license and dependency boundary, entry points, and consumers. The wire rules it implements belong to `docs/specs/dor-tool.md` → Tool channel, Unsaved changes, Closing unsaved Tools, and Document navigation; `dor-tools/PROTOCOL.md` states them host-neutrally.

## Package

**Must stay MIT with no runtime dependencies, importing only its own modules**, so a Tool or a third-party host can embed it without FSL code or a transitive install. `dor-tools/api/test/boundary.test.mjs` fails on a declared dependency, a license change, or an import leaving `src`.

**Must stay below 1.0 until [Future](#future) is done.** New host capabilities land here, in the host, and in `docs/specs/dor-tool.md` together, one per change.

| Entry point | Tool side | Host side |
|---|---|---|
| `protocol` | the channel's names (`TOOL_HOST_ENV`, `TOOL_MESSAGE_METHOD`, and the handshake's proof domains); a builder per message, throwing on a value the host would refuse; a reader of the `rehydrate` parameter its page's first request carries; the save reply's encoder | `parseToolMessage`; the first load's `rehydrate` URL, built from the kept state and the fragment, and its bare form; the save request's body and the reply's parser |

- **The host (`lib`) must reach the package from source**, since no host build compiles the package first; `WORKSPACE_SOURCES` in `scripts/workspace-sources.mjs` maps it.
- **Must keep the channel's names equal to the `dor` control socket's handshake and method**, which Dormouse serves the channel on; `lib/src/lib/mirrored-constants.test.ts` pins them.
- `@dor-tools/scaffold` (`docs/specs/dor-tools-scaffold.md`) and `@dor-tools/suite` (`docs/specs/dor-tools-suite.md` → Packaging) speak the protocol through it; the scaffold holds the Node client, since this package imports nothing.

Source of truth: `dor-tools/api/src/` (a module per entry point); `dor-tools/api/package.json`.

## Future

**Scope: dor-tools-api** — what remains before publishing 1.0, in order.

- **New host capabilities**, each carrying its wire, library, and host halves: Tool preferences the host stores, Pane header buttons, and the like.
- **Theme through the library.** A subscription to the host's iframe theme (`docs/specs/theme.md` → Tool iframe themes), which today reaches Tools only through the proxy shim.
- **Publish.** `dor-tools/PROTOCOL.md` shipped inside the package, at a version past 0.1.
