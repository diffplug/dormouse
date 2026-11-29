# Dor Tools Library

> - See `docs/specs/glossary.md` for Session / Pane vocabulary.
> - Owns `dor-tools-lib`, the MIT package that Tools and their hosts share for the Tool integration protocol: its license and dependency boundary, entry points, and consumers. The wire rules it implements belong to `docs/specs/dor-tool.md` → OSC 367, Unsaved changes, Closing unsaved Tools, and Document navigation.

## Package

**Must stay MIT with no runtime dependencies, importing only its own modules**, so a Tool or a third-party host can embed it without FSL code or a transitive install. `dor-tools-lib/test/boundary.test.mjs` fails on a declared dependency, a license change, or an import leaving `src`.

**Must remain `private` until the protocol reaches 1.0.** New host capabilities land here, in the host, and in `docs/specs/dor-tool.md` together, one per change, before the first publish; see [Future](#future).

| Entry point | Tool side | Host side |
|---|---|---|
| `osc` | an encoder per verb, throwing on a value the host would ignore; a reader for its own dehydrate payload; the save reply's encoder | a parser per verb; the save request's body and the reply's parser |
| `protocol` | reads host messages | reads frame messages |
| `frame` | the save/reading-state channel client | — |

- **The host (`lib`) must reach the package from source**, since no host build compiles the package first; `WORKSPACE_SOURCES` in `scripts/workspace-sources.mjs` maps it.
- `dor-tools-builtin` speaks the protocol through it (`docs/specs/dor-tools-builtin.md` → Packaging).

Source of truth: `dor-tools-lib/src/` (a module per entry point); `dor-tools-lib/package.json`.

## Future

**Scope: dor-tools-lib** — what remains before publishing 1.0, in order.

- **New host capabilities**, each carrying its wire, library, and host halves: Tool preferences the host stores, Pane header buttons, and the like.
- **One save path for every Tool.** The built-in editors announce `save` and answer the host's save request (`docs/specs/dor-tool.md` → Closing unsaved Tools); then the iframe save channel retires, `protocol` and `frame` with it, once reading position, the prompt's labels, and Pocket's own save have another way.
- **Theme through the library.** A `frame` subscription to the host's iframe theme (`docs/specs/theme.md` → Tool iframe themes), which today reaches Tools only through the proxy shim.
- **Publish.** A host-neutral protocol reference inside the package, the OSC 367 collision sweep (`docs/specs/dor-tool.md` → Open questions), and npm trusted publishing.
