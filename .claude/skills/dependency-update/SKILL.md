---
name: dependency-update
description: Open the PRs that update Dormouse's npm and cargo dependencies, either the one weekly routine PR or the fix for an open security alert. Use for "update dependencies", "bump X", a Dependabot alert, or a published advisory in a package we ship, by hand or from tend.
---

# Update dependencies

**`.github/renovate.json` holds the policy; read its `packageRules` first.** Rules with a `groupName` name packages that move together, `allowedVersions` is a ceiling, and `minimumReleaseAge` is the youngest release to adopt. The `enabled: false` rule turns off Renovate, not you. Each rule's `description` says why. Never edit a rule to admit an update.

**Leave GitHub Actions pins and pgstencil to Renovate.** `.github/workflows/workflow-audit.yaml` recognizes only Renovate's pin bumps as routine.

Skip a package an open PR already updates, unless that PR is the routine one (**Routine**, step 3). Never merge.

## Security

Run for every open alert, on the first night it is open. Leave an alert alone when an open PR or issue already covers it, unless a fix has since been released:

```sh
gh api --paginate 'repos/diffplug/dormouse/dependabot/alerts?state=open&per_page=100' \
  --jq '.[] | [.number, .dependency.package.ecosystem, .dependency.package.name, .dependency.relationship, .security_advisory.severity, .security_vulnerability.vulnerable_version_range, (.security_vulnerability.first_patched_version.identifier // "no fix")] | @tsv'
```

1. Find every copy in the vulnerable range (`pnpm why -r <pkg>`, or `cargo tree -i <crate> --target all` in `standalone/src-tauri`), not only the one the alert names.
2. If the consumers' ranges admit the fix, lift the lockfile alone. Otherwise add a consumer-scoped override to `pnpm-workspace.yaml` in the form of its neighbours, with the advisory's ID in the comment. When an override crosses a major, cover its consumer in `scripts/dependency-overrides.test.mjs`.
3. Say in the PR which shipped product reaches the vulnerable code, or that none does, and name any copy left behind and why.

Open one PR per run for all alerts, unless one needs a migration. The cooldown is the one day in `vulnerabilityAlerts`, whatever the update type: when a fix is younger, leave it for the next run. When no fix exists, or it needs a maintainer's decision, file one tracking issue.

## Routine

1. List candidates with `pnpm outdated -r` and, in `standalone/src-tauri`, `cargo update --dry-run`. `pnpm outdated` omits overrides: compare the pins under `overrides:` in `pnpm-workspace.yaml` with their latest releases, and delete an override whose selector no longer matches anything.
2. Read the release notes between the two versions for every direct dependency. Projects publish fixes there that raise no Dependabot alert, `ws` among them. When a release fixes a vulnerability in something we ship, put it in its own PR, opened first, and name the advisory.
3. Open one PR for the rest of the run. Name its branch `deps/routine-<date>`, and no other PR's: that prefix is how the next run knows it. If one is still open, rebuild its branch from `main` and force-push it instead of opening another, keeping a maintainer's changes: a group they dropped stays out.
4. Give each of these with an update its own commit, so each can be reviewed and dropped alone, and put every other patch and minor in one more:
   - `@xterm/*`: only through `pnpm bump:xterm`, which picks a set built from one commit.
   - Tauri: the npm and cargo halves together.
   - Storybook.
   - Vite and Vitest.
   - The bundled Node.js runtime.
5. When an update fails CI, drop its package or group from the PR, and give the failure in the PR body. Drop one by regenerating the lockfile without it, never by reverting its commit alone: groups share lockfile entries.
6. List pending majors in the run's summary, each with what it would take. Open none; a `stripe` major moves production's webhook endpoint (`hosted/README.md` → Move the Stripe API version).

## Making the change

- **Lockfile only, where a range already admits the release**: `pnpm update -r --lockfile-only --no-save --depth Infinity <pkgs>`, then `pnpm install`. Name every member of a group in one command: moving `react-router` without `@react-router/dev` fails on unmet peers and changes nothing. Edit exact pins in `package.json` or `pnpm-workspace.yaml` first. Never edit `pnpm-lock.yaml` by hand.
- **Cargo**: run `cargo update -p <crate>` from `standalone/src-tauri`, where `.cargo/config.toml` sets the one-day cooldown. Cargo older than 1.100 ignores it, so check `cargo --version`, and with an older one check each release's date on crates.io.
- **Release age**: pnpm enforces only the one-day floor. For a routine update, check the dates against the longer minimum the policy sets for minors (`npm view <pkg> time --json`, from outside the checkout). Never pass a flag that skips the cooldown.
- **Disclosure**: run `node website/scripts/generate-deps.js` after `pnpm install` and commit what changes. CI fails without it.
- Read the lockfile diff before committing: every changed package must be one you meant to move, or a dependency of one.
- **Merging `main` into a dependency PR**: resolve `package.json` and `pnpm-workspace.yaml` by hand, take `main`'s `pnpm-lock.yaml`, then run the PR's update again, as above, for every package its body lists that `main` still has below the listed version, pinned to the listed version (`<pkg>@<version>`) so the rerun can't move past it. pnpm refuses a version for a package that is only transitive: leave the version off, and put the version it lands on in the PR body. Do the same with `Cargo.lock`, in `standalone/src-tauri`, using `cargo update -p <crate> --precise <version>`. Re-resolving `main`'s lockfile alone leaves a lockfile-only bump at the old version wherever the range still admits it, and CI stays green. Before pushing, check that every listed package is at its listed version or newer, and that the lockfile diff against `main` moves nothing backwards.
- Run the tests of each workspace whose dependencies moved, plus `node --test scripts/dependency-overrides.test.mjs scripts/supply-chain-config.test.mjs` and, for Tauri, `node --test standalone/scripts/tauri-lockstep.test.mjs`.

The PR body lists each package with its old and new version, and anything in the release notes that affects how we use it.
