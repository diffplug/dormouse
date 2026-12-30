# Dormouse

A mouse-friendly multitasking terminal built with pnpm, react, typescript, vite, tailwind, storybook, and xterm.js.

## Setup

```
git submodule update --init   # dor-tools/; again when a pull moves its pin
pnpm install     # install deps
pnpm setup:git   # once per clone: merge markdown sentence by sentence
pnpm build       # typecheck lib; build vscode extension, Pocket, frame origin, website, Hosted
```

**Inside Dormouse, run `innerdogfood`** — `dor tool innerdogfood`. The Tool shows the harness in its own pane and prints the command to drive it (`docs/specs/standalone.md` → "Standalone browser-dev harness").

**Tests.** `pnpm test` at the root runs CI's two test jobs (`pnpm test:checks`: the repo checks alone); in a package, its type check and tests. Always run through `pnpm`, which supplies the pinned Node. A package's `pretest` builds the upstream `dist`s its Node suites import: run it once before `pnpm exec vitest` or `node --test` on one file (`dor`: `pnpm build`).

| Where | Not obvious |
|---|---|
| `lib` | `tsc -b`; `tsc -p tsconfig.json` checks nothing. Stories: Selfie renders them (`selfie.config.json`) |
| `website`, `vscode-ext` | `pnpm test` is their only type check |
| `hosted` | its database suites need Docker; root `pnpm test` skips them |
| `standalone/src-tauri` | `cargo test` needs `DORMOUSE_NODE_BINARY`: a self-contained Node at the `devEngines` pin, such as `standalone/src-tauri/binaries/node-*` once a build has staged it |
| `innerdogfood`, `pnpm dev:standalone` | restart to re-stage sidecar, `dor`, or host edits |

## Refactoring

**Simplify the code you touch.** Reduce source length without golfing. Preserve behavior, determinism and performance. File and function length alone never justify a split.

- Inline single-use helpers and tighten the caller unless there’s a concrete reason to keep them, such as isolating early returns. Check evaluation order and captured state.
- Remove unreachable defenses. Assert internal invariants. Keep input validation and observable error recovery.
- Merge or invert conditions to flatten control flow.
- Optimize shared helpers with their callers. Look for redundant passes, copies and allocations.

## Worktrees

- **Must stack with `wt switch --create <branch> --base @`**, never `git switch -c` in an existing worktree; other sessions need its branch and path intact. Set the GitHub PR base separately.
- **Never relocate or remove active worktrees.** If a path is occupied, use `wt --config-set 'worktree-path="{{ repo_path }}/../{{ repo }}.{{ branch | sanitize }}.REAL"' switch <branch>`.
- **Must set agent commands' working directory explicitly** after switching. Run `git submodule update --init` and `pnpm install` in fresh worktrees.

## Architecture

- **`lib/`** — Shared React + TailwindCSS frontend library: components, tests, Storybook.
  - `lib/src/lib/platform/` — platform abstraction (`PlatformAdapter` interface, fake + VSCode adapters)
  - `lib/src/host/` — Node-side host modules bundled into both hosts: the iframe proxy, the agent-browser host, and `remote/` (the `BurrowService` both hosts run)
  - `lib/src/site/` — the dormouse.sh docs design the website and Hosted are both built from
  - `lib/src/remote/` — remote control: `burrow/` (laptop side: protocol-v1 session, security, the webview's responder + pairing UI), `client/` (phone-side protocol + `RemotePtyAdapter`), `pocket-app/` (Pocket shell), `one-time-app/` (the one-time phone page Hosted serves), `direct/` (the WebRTC direct path both ends run), `frame-origin/` (a frame origin's bootstrap page and service worker), `ws.ts` (shared socket surface)
- **`standalone/`** — Tauri desktop app (Rust + Vite frontend).
  - `standalone/sidecar/` — Node.js PTY manager (native PTY via node-pty, direct-path WebRTC via node-datachannel), bundled as the Tauri sidecar
  - `standalone/src-tauri/` — Rust backend bridging webview ↔ sidecar
- **`vscode-ext/`** — VS Code extension wrapping the lib in a webview (esbuild; node-pty via forked child process; direct-path WebRTC via node-datachannel, every platform's addon in one VSIX)
- **`website/`** — Marketing site (Vite) bundling part of the lib as an interactive demo on `FakePtyAdapter`
- **`relay/`** — Selfhost coordinating Relay for remote control (Hono): accounts + passkey auth in local JSON files (no database), WebSocket routing between Clients and Burrows, serves the built Pocket app
- **`hosted/`** — Hosted's five Workers: account and Better Auth (`hosted.dormouse.sh`), account-scoped Relay/Pocket and one-time Burrow route (`relay.`), one-time page and client route (`try.`), voice (`voice.`), frame origins (`*.dormouseusercontent.com`); Postgres.
- **`dor/`** — The `dor` CLI (stricli) staged onto the `PATH` of every Dormouse-launched terminal; talks to its host over a private control socket
- **`remote-lib-common/`** — Security primitives + remote wire contract shared by `relay`, the Burrow module in `lib`, and the Pocket app (bare ES2022 — no DOM or Node types)
- **`dor-lib-common/`** — Cross-platform external-process spawning (`spawnAndCapture`) and pure helpers (browser providers, local paths, IP literals) shared by `dor`, the `lib` host, and the webview. Despite the parallel names, the two `*-lib-common` packages are unrelated: `remote-lib-common` is remote security/wire, `dor-lib-common` is spawn plumbing and those helpers.
- **`dor-tools/`** — Dor Tools (MIT), the submodule `diffplug/dor-tools` (moving its pin: `docs/specs/dor-tools-suite.md` → Packaging):
  - `api/` (`@dor-tools/api`) — The Tool integration protocol (OSC 367) for Tools and their hosts; no runtime dependencies, on npm.
  - `scaffold/` (`@dor-tools/scaffold`) — Helpers for building a Tool on `api`: the capability server, save relay, and page theme.
  - `suite/` (`@dor-tools/suite`) — The built-in Tools (`builtin:markdown`, `builtin:image`, `builtin:html`, `builtin:media`, `builtin:code`, `builtin:folder`), loaded by `dor` from a separate runtime bundle; lib and the hosts import its pure format module.

**Burrow, Client, Relay** — the three remote-control roles — are defined in `docs/specs/glossary.md` -> "Roles". *Host* is reserved for the platform host, the `Host` header, hostnames, and self-hosting; *server* for HTTP servers and dev servers.

## Specs

A spec is the accurate reference for the current code: it states the invariants and edge cases the code alone does not show, and its paired `<foo>.rationale.md` holds the evidence. To modify a feature, read its spec plus the rationale sections for the headings you touch.

**Must choose a `Files` / `Code Map` section or section-local `Source of truth:` pointers, never both.** Either way, name the entrypoint a reader starts from and follows through imports, not every file or symbol a rule touches. Keep behavior and invariants in their owning sections, rather than repeating them in map descriptions.

- **`docs/specs/glossary.md`** — Canonical vocabulary: the Surface model, Session layers, `Window ⊃ Workspace ⊃ Pane ⊃ Surface`, transition verbs, invariants I1–I10. Read first; every spec defers to it for state, kind, and verb names.
- **`docs/specs/layout.md`** — The interaction model over the tiling engine: modes, command-mode dispatch, navigation, minimize/reattach, kill/rename, session lifecycle and persistence recovery, the Workspace model. Read before touching keyboard/navigation/mode/workspace behavior.
- **`docs/specs/reopen.md`** — Which user closes confirm, and Reopen (`⌘⇧T`, `u`, `dor reopen`) for closed Surfaces, Workspaces, and windows; Labs no-confirm delayed kill.
- **`docs/specs/shortcuts.md`** — Quick-reference table of every shortcut by mode/context; layout.md owns the behavior — update both when a binding changes.
- **`docs/specs/tiling-engine.md`** — **Lath**, the in-house headless tiling engine: pure split-tree core, never-re-parent LathHost adapter, wall store + engine, Lath-only persistence.
- **`docs/specs/alert.md`** — The Activity layer: alert tracks, attention model, TODO lifecycle, notification protocols with their sanitization rules, the Workspace union projection.
- **`docs/specs/terminal-state.md`** — Per-Session semantic state: CWD, prompt/command lifecycle, title candidates and header derivation, grouping keys.
- **`docs/specs/terminal-context.md`** — Unified terminal context and aux terminal: lifecycle, promotion, and source closure.
- **`docs/specs/terminal-escapes.md`** — Registry of every escape sequence parsed, answered, or ignored, each row pointing at its owning spec. Read before touching OSC/CSI parsing.
- **`docs/compatible-agents.md`** — Public agent guide plus the hidden recovery contract: shutdown capture, detection, single-use records, and cold-restore execution.
- **`docs/specs/transport.md`** — Adapter-agnostic webview ↔ host protocol: PTY lifecycle and buffering, reconnection, message contracts, persisted-session types, the invariants every adapter honors. A rule both hosts implement identically lives here, and each host spec points at it.
- **`docs/specs/mouse-and-clipboard.md`** — Terminal-owned selection, the copy editor (Auto / Exact / Spaces / No breaks, expand, per-break marks), paste tiers, smart URL/path extension, the mouse-ownership state matrix.
- **`docs/specs/theme.md`** — The two-layer CSS variable strategy, consumed-token resolver, terminal color contract, theme debugger.
- **`docs/specs/dor-cli.md`** — The `dor` CLI on every Dormouse terminal's `PATH`: bundling and env contract, `spawnAndCapture` rules, control-socket plumbing, the Surface handle model, the command set.
- **`docs/specs/chat.md`** — Agent conversations: the `chat:` handle, `dor list`'s `chat` field, the `dor chat` verbs, and chat owners.
- **`docs/specs/dor-browser.md`** — The browser surface: `BrowserPanel` with swappable `renderMode`, browser chrome, the agent-browser stack, the iframe proxy and CSP boundaries.
- **`docs/specs/webview-pane.md`** — The `webview` render mode, a native child webview showing a page at its real origin in standalone on macOS 14+ and Windows: host boundary, lifetime, visibility, keyboard.
- **`docs/specs/dor-tool.md`** — Dor Tools: the `tool` Surface — a terminal and a browser on one Session spine — its capability-gated verbs, OSC 367 contract, designation, trust, serving, and persistence.
- **`docs/specs/dor-tools-suite.md`** — The built-in Tools — the file handlers `builtin:markdown`, `builtin:image`, `builtin:html`, `builtin:media`, and `builtin:code`, and `builtin:folder`: formats, default order, grants, disk saves, listings, and their runtime packaging.
- **`docs/specs/dor-tools-api.md`** — `@dor-tools/api`, the MIT Tool-protocol package: its license and dependency boundary, entry points, versioning, and consumers.
- **`docs/specs/dor-tools-scaffold.md`** — `@dor-tools/scaffold`, the MIT helpers a Tool is built from: its dependency boundary and entry points.
- **`docs/specs/vscode.md`** — VS Code: webview ↔ Workspace mapping, persistence ordering, CSP, the build (update policy, `engines.vscode` floor).
- **`docs/specs/standalone.md`** — Tauri host: the Rust ↔ Node-sidecar bridge, boot sequence, AppBar, persistence, shutdown ordering, the build/dev workflow.
- **`docs/specs/auto-update.md`** — Standalone auto-update: check → approved download → install-on-quit, the Baseboard notice, Windows sidecar teardown, per-platform quit behavior.
- **`docs/specs/mobile-terminal-ui.md`** — The mobile composition (`MobileTerminalUi` / `MobileWall`): full-screen terminal panned above the keyboard, touch modes, the radial gesture menu, the Type composer, the Sessions screen and its Settings; shipped in the Pocket playground and the Pocket app.
- **`docs/specs/tutorial.md`** — Website playground tutorial: device-specific routes, the `tutorial` runner and progress state, desktop and Pocket profiles, the desktop's copy-on-write in-memory filesystem and playground `dor`, the lib hooks for tutorial observability.
- **`docs/specs/website-docs.md`** — Public documentation on the marketing site: the generated references, the Markdown rendering contract they share, the left rail across the docs section, `vscode-ext/README.md` as the canonical guide published off-site, and the lint that pins their links.
- **`docs/specs/remote-security-model.md`** — Remote-control trust model: one Noise channel per ceremony, passkeys proving presence inside it, per-Burrow Client statics, the Burrow (not the Relay) authorizing the pair. Read first for anything remote.
- **`docs/specs/remote-network.md`** — The network policy (networking off; on, phones held to allowed networks or not; or through your Relay): its choke points, the update reminder, the Local networks path check, Cloudflare STUN, and each level's paired-phone path.
- **`docs/specs/remote-api.md`** — What an authorized Client speaks: the shipped terminal-only **protocol-v1** and the staged remainder.
- **`docs/specs/relay.md`** — The selfhost Relay plus the desktop Burrow service the Tauri sidecar and VS Code extension host run: config, state files, HTTP API, routing, the baked Relay origin, enrollment, Settings → Remote control, installing it.
- **`docs/specs/hosted.md`** — Hosted accounts: login/linking policy, account-scoped Relay and enrollment, Worker deployment, local development, and staged paid services.
- **`docs/specs/one-time.md`** — One-time connection: the link a laptop shows, its Settings panel and Baseboard indicator, the Hosted rendezvous wire that carries only its handshake, the phone page Hosted serves, and the direct-only session; no account, nothing saved.
- **`docs/specs/security-hosted.md`** — Hosted account origin, identity, and deployment security checks.
- **`SELF_HOST.md`** (repo root) — Self-host deployment: the assistant-run install runbook plus the Installer contract that `docs/specs/security-remote.md`'s `FAIL IF` lines and `scripts/deploy-lint.mjs` audit.
- **`docs/specs/pricing.md`** — Pricing: the tiers and founding ladder, what the Individual plan grants, how a desktop proves membership, the managed-voice boundary, and the `/hosted` page contract; the checkout survey is staged.
- **`docs/specs/pocket-app.md`** — Pocket: the remote session is a `PlatformAdapter` (`RemotePtyAdapter`), so Pocket is auth screens plus the mobile composition; owns the same-origin deployment rule.
- **`docs/specs/deploy.md`** — Release process: artifact matrix, release checklist, two-stage sign-and-release pipeline, updater manifest, changelog flow.
- **`docs/specs/security.md`** — The features Dormouse offers, what it does not defend, the known gaps, and how it is all checked; published at `/security` with the guarantees gathered from the domain specs, rows split by audience. Read first for anything security. It alone states each known gap and accepted risk; other security specs and the audit preamble point at it. Root `SECURITY.md` is the GitHub policy pointer at it.
- **`docs/specs/security-local.md`** — The boundaries a user of the local application has: terminal output, browser panes, the `dor` control socket, loopback listeners, persisted state.
- **`docs/specs/security-remote.md`** — The audited checks on remote control: trust boundary, relay origin, credentials at rest, the setup password, cross-origin access, network posture, what crosses the boundary.
- **`docs/specs/security-supply-chain.md`** — Disclosure of everything that reaches a user's machine, the bundled runtime pin, dependency cooldown and alerts.
- **`docs/specs/security-ci.md`** — GitHub Actions, the tend bot, and the two release paths: what each identity can reach and what stays admin-gated.
- **`docs/specs/security-audit.md`** — The nightly audit contract: schedule and release gate, the domains and their prompts in `.github/audit/`, orchestration, outcomes, reporting, `AUDIT_PAT`. `scripts/security-audit-local.sh` runs it locally.

When code covered by a spec changes, change the spec. Where two specs overlap (pane header elements), layout.md holds any placement or size another module relies on, alert.md behavior and which visual state shows when — never how one looks (What stays). `docs/stories/*.mdx` narrate user flows and own nothing; when a feature spec changes, check whether its walkthroughs need the same edit — the specs win where they disagree.

**What, not why.** A spec says what the code is: each rule once in the corpus, its own spec included, as a bolded imperative, in the spec that owns it. Every other mention is a bare pointer to the spec and heading: no restated clause, no bolded imperative, no count of its items. The why (evidence, measurements, dead approaches, history) goes to `docs/specs/<foo>.rationale.md` (required past 2,500 words), keyed by the spec's headings and marked `(rationale)` at the rule it backs. Keep the rationale concise too: it is read to change one rule, not to relearn the codebase, and deleting or changing a rule deletes or rewrites its entry in the same edit.

- **Keying.** Each `## X` in `<foo>.rationale.md` is a heading in `<foo>.md`, at any level, including one under `## Future`. A rule whose evidence moved gets a trailing `(rationale)` marker, alone or as the last item of its parenthetical (`(…; rationale)`) — a hint, not a link — and the marker replaces the why-clause; a rule never carries both. Rationale files are informative, not normative: no `## Future`, no `Reserved:`, no `Source of truth:` obligations, no bolded imperatives; a constraint the code must keep is never only there — it is a spec rule or a comment at its code; date measurements (`measured in Safari 26.5, 2026-08`) so later pruning is safe.
- **Rule first.** Within a spec paragraph the normative statement leads and any remaining inline why follows (applied opportunistically, not as a corpus rewrite).

**What stays.** A spec holds contracts, not mechanism:

- **Must pass two questions before keeping a rule:** would a reviewer reject a change that broke it, and could that change's author miss the break? What anyone sees by opening the page or file — an icon, a label, an asset's source — fails the second, and no **Keep** category rescues it.
- **Keep** what crosses a module, process, or host boundary; the semantics a user or caller relies on, with their edge cases; what another spec defers to; and what no code shows — a human process, a repository setting, a compatibility or security bound. Such a fact (a constant, bound, direction, "only" or "never") stays in the spec, not the rationale.
- **Never keep** what one module alone carries: presentation (durations, sizes, styling, copy text) and mechanism (call order, locking, a state machine's steps outside a declared complete model, a caller list). It lives at that code as a comment, test, or story, and the spec says nothing. Move a non-obvious constraint into a comment there first. **Never cite a spec from a comment that states its fact itself**: cite a section only for a contract the code relies on but does not state, since a citation's lint proves the heading exists, never that the fact is still under it. Test, story, and dev-tooling requirements live with their tests; a spec keeps only an isolation or auth fact another worktree or agent relies on, and a `FAIL IF` stays.
- **Never copy a value the code computes**, unless a peer, another deploy, or an older build must agree with it.

**House form for rules.** A rule leads with a bolded imperative — **Never …**, **Must …**, **May …** — and at most one clause of why; the bold carries the emphasis, so scaffolding ("deliberately", "note that") is deleted. An audited rule leads with **FAIL IF** instead — the condition, what the auditor reads, at most one clause of why — and lives only in a `docs/specs/security*.md` spec, each claimed by exactly one domain prompt in `.github/audit/`, which cites its sections and never restates their values. Its ID, a code span right after the bold (``**FAIL IF** `S42` ``), names it wherever it moves: a new rule takes `next` from `scripts/security-rule-ids.json` and bumps it, and a deleted rule's ID goes to `retired`, never reused. An audited section of a security spec other than `security.md` and `security-audit.md` sits under a `| Guarantee | Feature | Pinned by |` table of the promises its checks hold, which `/security` gathers (`docs/specs/website-docs.md` -> `/security` spec). Every bolded imperative in a security spec other than `security.md` is a **FAIL IF**; a rule no audit checks moves to its feature spec, never dropped, or stays where it has none. Where a feature spec states the same fact, the `FAIL IF` owns the checkable property and the feature spec keeps the mechanism, pointing at its section. A rule list, precedence ladder, or flow renders as invariant bullets or a table, not prose; number rules only where another spec cites them. Consolidate `Source of truth:` pointers at the end of a section, as `` `symbol` in `path` `` with full repo paths — a bare file name dodges the path lint and rots. Cite a test file only where it pins a rule the code does not make obvious; never quote a test title or reproduce its case inventory. A diagram earns its place only for ordering or fan-out no table carries, or as part of a spec's declared complete model (`docs/specs/alert.md` -> "State machines"); prose beside a figure or table adds only what it cannot show, and a flow converts to a numbered list, never a sentence. A table cell states the fact, the section the rule, the rationale the why; a qualifier repeated in every row becomes a caption. A coined term is defined at its heading, not in an intro. Registries — `docs/specs/terminal-escapes.md`, `docs/specs/shortcuts.md`, the glossary tables — keep their inventories and own no behavior.

Generated help and canonical types own syntax and shape, and a spec never restates them; a spec also states the contract of a consumer that does not exist yet. Navigation maps use full repo paths with short role descriptions. Protocols, command orchestration, and cross-package boundaries state direction and scope. Docs-only compression spot-checks referenced symbols, message directions, and root-vs-package script ownership against code before committing.

**Front matter.** Every spec using Session / Pane / Door / baseboard / passthrough vocabulary opens with a ``See `docs/specs/glossary.md` for ...`` callout (exemplars: `layout.md`, `alert.md`, `terminal-state.md`); introducing that vocabulary into a spec without the callout adds it in the same edit. The callout licenses glossary terms bare — never re-explain them locally. The front matter is one blockquote under the title, one `> - ` bullet per entry: the callout plus, where useful, what the spec owns, what it defers and to whom, and what to read first; a lone entry is a plain `> ` line. Ownership is stated there once, never re-disclaimed per section.

### Spec lifecycle

Specs are written ahead of the code: a new component's spec starts as a full design (a "dream"), is cut to the smallest slice that unblocks the system, that slice is built, and the uncut remainder is kept because it was expensive to generate and stays useful for planning. These conventions keep the body an accurate reference for the current code:

- **The fold.** Everything above `## Future` describes the code as it is — present tense, anchored to the code by its pointers or map. Everything unbuilt lives under `## Future`, always the last section; a spec with no unbuilt design has none.
- **Design-stage specs.** A spec for a component that does not exist yet keeps its whole design under `## Future`, opens with `> Status: design — nothing here is implemented yet.`, and is indexed above like any other.
- **Named scopes.** A cut is recorded as a named scope at the top of `## Future` (`**Scope: dor-tools**`), listing what remains, in staged order where it has one. A scope is defined in exactly one spec; other specs link it by name and never restate it. Rollout ledgers live in the owning spec's `## Future`, nowhere else.
- **Reservations.** Unbuilt design that constrains present code — a reserved wire field, a reserved ref grammar, an additive-evolution guarantee — is stated in the body, marked `Reserved:`, pointing at the `## Future` item it serves. Test: if deleting the sentence would let someone break future compatibility today, it belongs in the body.
- **Promotion is part of done.** A staged item is finished only when its text moves above the fold — "will" rewritten to "is", its pointer or map entry added — and the built portion is deleted from `## Future`. Never leave completed plan text (build orders, phase lists) below the fold; git keeps the record.

`scripts/spec-lint.mjs` (`pnpm lint:specs`, the first step of the root `pnpm test`) enforces the mechanically checkable conventions above — its header comment lists the checks — and ratchets size: every spec, this file, `SECURITY.md`, and `SELF_HOST.md` carry a word budget in `scripts/spec-word-budgets.json`, its size rounded up to the nearest 50. Rationale files carry none. Over budget: cut to fit, or re-baseline with `node scripts/spec-lint.mjs --ratchet <spec>` in the same PR. A spec the change leaves alone gets 50 words of grace, so specs that two merged PRs pushed over together never block main or an unrelated PR. `SECURITY.md`, `SELF_HOST.md`, and `docs/compatible-agents.md` ride the same checks. Advisory prose reviews follow `docs/prose-audit.md` (`pnpm audit:prose`).

Eight sibling lints run in `pnpm test`. Seven enforce one invariant a spec states in prose and name the line they enforce; only `public-docs-lint` (for its image-base and guide-section contracts) and `e2e-lint` read that prose and fail when the line is gone. `ps1-cmdlet-lint` guards what parsing the Windows installer cannot see:

| Lint | Enforces |
|---|---|
| `scripts/public-docs-lint.mjs` (`pnpm lint:public-docs`) | The public-doc contracts in `docs/specs/website-docs.md`, every inventory derived from the file that owns it. |
| `scripts/xterm-lint.mjs` (`pnpm lint:xterm`) | The `@xterm/*` version lockstep in `docs/specs/layout.md` -> "Renderer". |
| `scripts/loopback-lint.mjs` (`pnpm lint:loopback`) | `docs/specs/security-local.md` -> "Loopback Listeners": a loopback bind is not an access control — a new listener references a guard module or is allowlisted with a reason; and "Network policy": nothing shipped binds beyond loopback. |
| `scripts/outbound-lint.mjs` (`pnpm lint:outbound`) | `docs/specs/security-local.md` -> "Network policy": every network primitive in shipped code is classified with a reason, guarded files take the guarded transport, and no CSP, Tauri plugin, capability, or Rust client reaches past this machine; and "Webview panes": wry only in the pane-webview file, handing a page no IPC, script, scheme, or devtools; on Windows, external schemes cancelled, SmartScreen off, no view dropped. |
| `scripts/deploy-lint.mjs` (`pnpm lint:deploy`) | `docs/specs/security-remote.md` -> "Credentials at rest" and "Network posture (self-hosted)": the installer controls binding all three of `deploy/local/install-{macos,windows,linux}`. |
| `scripts/workflow-lint.mjs` (`pnpm lint:workflows`) | The workflow-file `FAIL IF` lines of `docs/specs/security-ci.md`: commit-pinned actions, triggers, effective permissions, where publish and tagging credentials are read. |
| `scripts/ps1-cmdlet-lint.mjs` (`pnpm lint:deploy`) | Every `Verb-Noun` call in `deploy/local/install-windows.ps1` uses an approved verb and a noun outside this project's vocabulary. CI's Windows leg runs only its rollback functions (`scripts/installer-windows-rollback-test.ps1`), so elsewhere this lint alone catches a misnamed cmdlet. |
| `scripts/e2e-lint.mjs` (`pnpm lint:e2e`) | The structural half of `docs/specs/security-remote.md` -> "Remote Control": no Noise suite but the three the IK sunset narrows, the Client's chosen at one site and each responder's fixed at its call, one ACL writer, no JavaScript curve, no legacy relay discriminant, no Relay-side protocol-v1 type, no one-time reader in the Relay or `BurrowRuntime`, no store in the one-time phone, no one-time page or phone route in Hosted's relay Worker, no presence window outside the Burrow, no checked-in service worker, no optional field on a ciphertext or transcript; and `docs/specs/security-hosted.md`: no frame read in Hosted's one-time room, or decoded or kept in its `RelayRoom`. |

`scripts/spec-lint-selftest.mjs` plants a defect for each finding check in the spec lint, not for every message. The `deploy`, `e2e`, `loopback`, and `outbound` lints carry self-tests that mutate their rules (every rule of the first two, most of the last two) in whichever direction each points: a present-control rule has its control deleted (and, for exact-count rules, a copy added), a `forbidden` rule has the banned text appended. `scripts/e2e-lint-selftest.mjs` is mostly the second kind; `scripts/deploy-lint-selftest.mjs` mostly the first. Either way the lint must go red. **A rule added to one of these lints without its self-test case is not enforced** — it is a claim that something is checked. They share plumbing, and only that, through `scripts/lint-kit.mjs`, which re-runs each in a sandbox copy of the tree: **a self-test must never write the checkout**. The root `pnpm test` runs them all through `scripts/lint-selftest-isolation.test.mjs`, which fails if one does. `scripts/installer-verify-test.mjs` (also `pnpm lint:deploy`) runs the installer shell helpers lint can only read, extracted from the shipped files; `scripts/ps1-cmdlet-lint-selftest.mjs` carries the `ps1-cmdlet` lint's mutations. `scripts/workflow-lint.test.mjs` plants each workflow-lint violation in an in-memory copy of the files. `pnpm test` also runs `scripts/clamp-issue-body-selftest.mjs`, the test for `scripts/clamp-issue-body.mjs` (the helper the audit workflows use to keep an issue body postable); it lives at the repo root because its callers do. A stale seed in `.github/audit/canaries/` fails `scripts/security-audit-canary.test.mjs`.

## Markdown

**Must write each markdown paragraph and list item on one source line**, in every tracked `*.md` and `*.mdx` except `dor-tools/SHOWCASE.md` (one screenshot per line, as dor-tools requires): a newline is a block boundary, never a wrap, and never a hard line break. `scripts/md-unwrap.mjs` (`pnpm lint:md`, part of `pnpm test`) enforces it; `node scripts/md-unwrap.mjs --fix` joins wrapped paragraphs. `pnpm setup:git` makes `scripts/md-merge.mjs` this clone's merge driver for them, so edits to different sentences of one paragraph merge; a conflict leaves its sentences one per line for `--fix` to rejoin once resolved.

## Design

See [PRODUCT.md](PRODUCT.md) for users, brand personality, and aesthetic direction (including the anti-references), and [DESIGN.md](DESIGN.md) for the full design system — tokens, named rules, and component vocabulary. Key principles:

1. **Native first** — Inside VSCode, feel indistinguishable from a built-in feature. Use the host's theme tokens.
2. **Information density without intimidation** — Dense for power users, approachable for beginners. Progressive disclosure.
3. **Status at a glance** — Scannable in under a second across many terminals.
4. **No chrome, all content** — Minimize UI chrome. Terminals are the content.
5. **Theme-adaptive** — Never hardcode colors. Support light and dark from day one.
6. **Keyboard as full as the mouse** — Number every choice; a key sinks its control on keydown and acts on keyup ([DESIGN.md](DESIGN.md) → Keyboard Choices).

The concrete type scale, color strategy (surfaces, foregrounds, header palette, dynamic door bg, selection ring), and shared chrome constants live in [`lib/src/components/design.tsx`](lib/src/components/design.tsx) — read it before adding or changing any `text-*`, `bg-*`, `text-color-*`, or border class anywhere in `lib/src/`. `docs/specs/theme.md` → "Runtime model" owns how the token files are split; `DESIGN.md` → "Don't" owns what adding one costs.

<!-- dor-skill:begin r1 — managed by `dor skill --install`; edits inside are overwritten -->
## Running inside Dormouse

If the `DORMOUSE_SURFACE_ID` environment variable is set, this terminal is hosted by [Dormouse](https://dormouse.sh) and the `dor` CLI is on your `PATH`. **Run `dor skill` first and do what it says** — it teaches you to use the terminal fully (visible panes, browser surfaces, sub-agents). Two rules are mandatory whether or not you have read it:

- **NEVER start a long-running process — a dev server, a `--watch`, any daemon — as a background subprocess.** It would be invisible to the user and die with your shell. ALWAYS run it with `dor ensure -- <command>` (e.g. `dor ensure -- npm run dev`), which puts it in a visible pane that outlives you and is reused instead of duplicated on re-runs.
- **NEVER use a built-in, native, or bundled browser tool to open, view, or drive a web page.** ALWAYS use `dor agent-browser` (agent-browser) — `dor agent-browser open <url>`, `dor agent-browser click @e3`, and so on — so the page renders in a Dormouse pane the user can watch.

If `DORMOUSE_SURFACE_ID` is not set, ignore this section — `dor` is not here.
<!-- dor-skill:end -->
