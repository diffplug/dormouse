# Supply Chain Security

> - Owns what Dormouse puts on a user's machine, and what Dormouse Hosted serves to their devices and runs for them — the dependency graph, the bundled runtime, the themes — how that is disclosed, and the cooldown before a new release is adopted, maintainer tooling outside the lockfile included.
> - Defers the disclosure page's rendering to `docs/specs/website-docs.md -> "Reference page chrome"` and the runtime's build to `docs/specs/standalone.md`.
> - Read `docs/specs/security.md` first; `docs/specs/security-audit.md` says how the `FAIL IF` lines here are run.

## Disclosure

| Guarantee | Feature | Pinned by |
| --- | --- | --- |
| **Every npm and cargo dependency and the Node.js runtime Dormouse puts on a user's machine, or Dormouse Hosted serves to their devices or runs for them, is disclosed** at [dormouse.sh/supply-chain](https://dormouse.sh/supply-chain), and a change without the disclosure fails CI. |  | `.github/workflows/ci.yml`, `website/scripts/product-sections.test.js`, `website/scripts/dependency-workspaces.test.js`, `website/scripts/hosted-bundles.test.js` |

A dependency is added only when necessary, justified against its supply-chain risk.

**Every npm and cargo dependency and the Node.js runtime Dormouse *puts on a user's machine*, or Dormouse Hosted *serves to their devices or runs for them*, is listed at [dormouse.sh/supply-chain](https://dormouse.sh/supply-chain).** The test is narrower than "everything a user runs" (rationale). Three inventories, none of which holds the web runtime the desktop installers bring (`docs/specs/security.md` -> "Known gaps"):

- every npm dependency, direct and transitive, by section: Terminal, Built-in Tools, Relay, Hosted
- every cargo dependency, direct and transitive
- the Node.js runtime bundled as a Tauri sidecar in the standalone app

Every workspace is classified from its shipping route: a product root or runtime edge if Dormouse writes its files onto a user's disk or Hosted serves or runs them, an exclusion only if it does neither.

**Must disclose each npm release once, in the first section whose roots reach it**; an earlier section never enters a later section's root. **Never call the Built-in Tools optional or unshipped**: every install ships them inside `dor` (what their frame reaches: `docs/specs/security-local.md` → Local-file viewer). **Must merge a package's releases into one row per name and license**.

**Must root the Hosted section at `dormouse-hosted`**: one package holds its application Workers and the account page, so the section lists more than any one Worker bundles (rationale). Pocket and the one-time page, which `hosted/` builds from `dormouse-lib`, are disclosed through the Terminal's `dormouse-lib` root. **Never follow an optional peer edge in the Hosted section**: Hosted ships only esbuild bundles, which hold an optional peer only where code imports it (rationale). **Must fail generation when a Hosted Worker, the account page, the Terminal, or the built-in Tools bundles an undisclosed release** (`assertHostedBundlesDisclosed`, `assertProductBundlesDisclosed` in `website/scripts/hosted-bundles.js`; rationale).

**External binaries are outside this graph by construction** — the user's shell, and the CLIs `dor agent-browser` and `dor playwright` forward to (`npm i -g agent-browser`, `npm i -g @playwright/cli`; dependencies of nothing here, resolved off `PATH` or an override variable). **Dormouse instead ships nothing that pulls them in silently**.

The dependency lists are regenerated and committed with every production dependency change (rationale).

The built-in Tools' source is the `dor-tools/` submodule (`docs/specs/dor-tools-suite.md` → Packaging); its npm dependencies install, and are disclosed, as the root lockfile resolves them, never as its own lockfile does.

**Cargo discloses build edges but not dev edges, and a git-patched crate at its fork.** `website/scripts/cargo-dependencies.test.js` pins both.

**Must disclose a peer dependency where pnpm linked it for that instance**, beside the package in its own `.pnpm/<id>/node_modules`, never through the hidden hoist: a required peer always, an optional one only when pnpm supplied it, outside Hosted (rationale).

**An unresolvable dependency throws unless an optional-edge rule covers it.** `node-datachannel` publishes one prebuilt package per platform, and pnpm installs only the host's.

- **Optional, declared by an external package: skipped.** The Tauri bundle copies `standalone/sidecar/node_modules` and the VSIX stages only the platform packages `vscode-ext/package.json` declares (`docs/specs/vscode.md` → "The direct path"), so a prebuild the addon alone declares (android, musl) reaches nobody.
- **Installed, optional, declared by an external package, and naming an `os`, `cpu`, or `libc`: disclosed with every sibling in that block at the same exact version string, described from it**, unless a product root declares it (rationale).
- **Optional, declared by a product root: described from a sibling in the same `optionalDependencies` block at the same exact version string** — published in lockstep, so the disclosure is identical on every machine. No such sibling installed throws.

**Bundled themes are disclosed outside that lockfile walk.** The themes compiled into every build (`lib/src/lib/themes/bundled.json`) come from OpenVSX extensions, not npm, so `website/scripts/generate-deps.js` appends the checked-in `lib/src/lib/themes/bundled-extensions.json` to the npm table instead. Both files are committed and can drift (rationale). `lib/src/lib/themes/bundled-extensions.test.ts` pins them, joining on the `extensionId` each disclosure record carries. **The join is on the extension set only** — `bundled.json` carries no version or license, so nothing pins a hand-edit to those published fields.

- **FAIL IF** `S253` `node website/scripts/generate-deps.js` changes `website/src/data/dependencies-npm.json`, `website/src/data/dependencies-cargo.json`, or `website/src/data/dependencies-runtime.json` when run in a clean checkout of the audited commit, its submodule included, after `pnpm install --frozen-lockfile` (rationale).
- **FAIL IF** `S254` `.github/workflows/ci.yml` stops running that generator under that same install precondition, or stops failing on a diff in any one of those three snapshots; none is exempt from the gate (rationale).
- **FAIL IF** `S255` the generator stops naming `dormouse-lib` as a Terminal root independently of workspace edges (rationale), names a root or exclusion by anything but its package name, or stops rejecting, before generating disclosure, an unclassified workspace or an exclusion reachable from a product root over runtime and optional edges (development edges do not count). The rejection is pinned by `website/scripts/dependency-workspaces.test.js`; the Terminal's `dormouse-lib` root is not.
- **FAIL IF** `S256` the disclosure omits the graph of a workspace whose files reach a user's disk or that Hosted serves or runs, or excludes such a workspace. A judgement item: derive the routes from `pnpm-workspace.yaml` and the builds — the VSIX (`vscode-ext/package.json`), the Tauri bundle and its sidecar (`standalone/src-tauri/tauri.conf.json`, `standalone/vite.config.ts`), `dor`'s bundle (`dor/package.json`), the self-host install (`deploy/local/`), and Hosted's build (`hosted/package.json`, every `hosted/scripts/stage-*.mjs`, every `hosted/wrangler*.jsonc`) — not the generator's arrays, which it enforces but cannot justify (rationale).

Source of truth: `productSections` / `excludedWorkspacePackages` in `website/scripts/product-sections.js`; `assertWorkspaceCoverage` in `website/scripts/dependency-workspaces.js`.

## Bundled runtime

| Guarantee | Feature | Pinned by |
| --- | --- | --- |
| **The bundled runtime is the version disclosed.** The build verifies the binary against the pin. |  | `standalone/src-tauri/build.rs` |

**The standalone app ships a Node.js runtime binary**, copied into the Tauri bundle as a sidecar by `standalone/src-tauri/build.rs`.

- **Its version is pinned exactly in the root `package.json` under `devEngines.runtime.version`**, and the build is the authority.
- **The supply-chain page reads the same pin**, so the disclosed version provably equals the runtime users receive.
- **The pin's major is deliberate and manual** — updates stay within the major `@types/node` shares (`.github/renovate.json`); workflows that do not bundle the runtime may track the same pinned major.

The Windows runtime's PE Subsystem field is patched from console (3) to GUI (2) (`docs/specs/standalone.md -> "Windows node subsystem"`; rationale).

- **FAIL IF** `S257` the root `package.json` is missing `devEngines.runtime.version`, or its value is not an exact `MAJOR.MINOR.PATCH` Node.js version — a bare major such as `24` is not acceptable. Pinned by `scripts/supply-chain-config.test.mjs`.
- **FAIL IF** `S258` `standalone/src-tauri/build.rs` no longer runs `--version` on the binary it is about to bundle and fails the build unless it matches `package.json`'s `devEngines.runtime.version`, or if the check is skipped for any configuration the release matrix builds. One deliberate skip is permitted: `verify_node_version` cannot execute a foreign-arch binary, so it warns and returns when `host != target` — acceptable only while every entry in `release.yml`'s standalone matrix builds on a runner of its own target. A cross-compiled entry, which `resolve_node_binary` admits only when `DORMOUSE_NODE_BINARY` or `NODE_BINARY` names the binary, would bundle it unverified and fails this check.
- **FAIL IF** `S259` `standalone/src-tauri/build.rs` patches the Windows runtime other than after `verify_node_version` returns, changes anything but its two-byte PE Subsystem field, or patches a starting value other than console (3).
- **FAIL IF** `S260` the `build-standalone` job in `.github/workflows/release.yml` does not install the pinned runtime via `node-version-file: package.json`, **or** the root `package.json` gains a `volta.node` or `engines.node` field — alternate version declarations are forbidden (rationale). Other jobs may pin `node-version` inline since their interpreter is never bundled. Pinned by `scripts/supply-chain-config.test.mjs`.
- **FAIL IF** `S278` a step of the `build-standalone` job in `.github/workflows/release.yml` passes `--no-runtime` to pnpm, whose runtime, checked against the lockfile, is the binary the build bundles (rationale). Pinned by `scripts/supply-chain-config.test.mjs`.

Source of truth: `bundle_node_runtime` / `verify_node_version` in `standalone/src-tauri/build.rs`; `getBundledRuntimeDependencies` in `website/scripts/generate-deps.js`.

## Cooldown and alerts

| Guarantee | Feature | Pinned by |
| --- | --- | --- |
| **Renovate version updates and pnpm dependency resolution require at least a 24-hour cooldown**, except audited pgstencil releases approved with 2FA. |  | `scripts/supply-chain-config.test.mjs` |

dormouse-bot opens npm and cargo updates under `.github/renovate.json`'s policy; Renovate opens the rest. Cooldown limitations: `docs/specs/security.md` -> "Known gaps".

- **FAIL IF** `S261` `pnpm-workspace.yaml` is missing `minimumReleaseAge: 1440`. Pinned by `scripts/supply-chain-config.test.mjs`.
- **FAIL IF** `S262` `minimumReleaseAgeExclude` in `pnpm-workspace.yaml` contains anything except `pgstencil` and `@pgstencil/*`, or a Renovate `minimumReleaseAge: null` exception is not a package rule scoped to the `npm` manager and only `pgstencil` or `@pgstencil/**` (rationale). Pinned by `scripts/supply-chain-config.test.mjs`.
- **FAIL IF** `S263` `.github/renovate.json` omits `npm`, `cargo`, or `github-actions` from `enabledManagers`, limits any enabled manager with `includePaths` or `ignorePaths`, lacks a global `minimumReleaseAge` of at least one day, or any scope weakens that floor outside the `S262` exception. The root explicitly sets `minimumReleaseAgeBehaviour: "timestamp-required"` and `internalChecksFilter: "strict"`; no scope relaxes either (rationale). Pinned by `scripts/supply-chain-config.test.mjs`.
- **FAIL IF** `S264` `.github/renovate.json` has no enabled, unscheduled `vulnerabilityAlerts` block with an explicit `minimumReleaseAge` of at least one day (rationale). Pinned by `scripts/supply-chain-config.test.mjs`.
- **FAIL IF** `S266` secret scanning or its push protection is disabled on the repository (`gh api repos/diffplug/dormouse --jq .security_and_analysis`), or Dependabot alerts are off (`GET /repos/diffplug/dormouse/vulnerability-alerts` must answer 204, not 404). Push protection is the one control that acts *before* a credential lands, blocking a push whose diff carries a recognized provider token; it applies to `dormouse-bot` too (rationale). Pinned by `scripts/github-state-check.mjs`.
- **FAIL IF** `S267` zizmor or actionlint, which `.github/workflows/ci.yml` installs outside the lockfile, or the `age` that `.github/workflows/security-audit.yaml` seals transcripts and `.github/workflows/hosted-production.yml` seals backups with, is not pinned to an exact version and verified by hash (`.github/zizmor-requirements.txt`, the actionlint and age tarballs' SHA-256), age at one pin; each is bumped by hand to a release past the cooldown. Pinned by `scripts/supply-chain-config.test.mjs`.
