---
name: dependency-update
description: Open the PRs that update Dormouse's npm and cargo dependencies, either the weekly routine batch or the fix for an open security alert. Use for "update dependencies", "bump X", a Dependabot alert, or a published advisory in a package we ship, by hand or from tend.
---

# Update dependencies

**`.github/renovate.json` holds the policy; read its `packageRules` first.** Rules with a `groupName` name packages that move in one PR, `allowedVersions` is a ceiling, `minimumReleaseAge` is the youngest release to adopt, and `dependencyDashboardApproval` means report it and never open it. Each rule's `description` says why. Never edit a rule to admit an update.

**Leave GitHub Actions pins and pgstencil to Renovate.** `.github/workflows/workflow-audit.yaml` recognizes only Renovate's pin bumps as routine.

Skip a package an open PR already updates, except to take over a Renovate PR as below. Never merge.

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
3. Open one PR for every patch and minor that belongs to no group below. Drop a package that fails CI from the batch, and give the failure in the PR body.
4. Open a separate PR for each of these with an update:
   - `@xterm/*`: only through `pnpm bump:xterm`, which picks a set built from one commit.
   - Tauri: the npm and cargo halves together.
   - Storybook.
   - Vite and Vitest.
   - The bundled Node.js runtime.
5. List pending majors in the run's summary, each with what it would take. Open none.

If Renovate has an open PR that conflicts or is stale, carry its update in the batch and name it in the body.

## Making the change

- **Lockfile only, where a range already admits the release**: `pnpm update -r --lockfile-only --no-save --depth Infinity <pkgs>`, then `pnpm install`. Name every member of a group in one command: moving `react-router` without `@react-router/dev` fails on unmet peers and changes nothing. Edit exact pins in `package.json` or `pnpm-workspace.yaml` first. Never edit `pnpm-lock.yaml` by hand.
- **Cargo**: run `cargo update -p <crate>` from `standalone/src-tauri`, where `.cargo/config.toml` sets the one-day cooldown. Cargo older than 1.100 ignores it, so check `cargo --version`, and with an older one check each release's date on crates.io.
- **Release age**: pnpm enforces only the one-day floor. For a routine update, check the dates against the longer minimum the policy sets for minors (`npm view <pkg> time --json`, from outside the checkout). Never pass a flag that skips the cooldown.
- **Disclosure**: run `node website/scripts/generate-deps.js` after `pnpm install` and commit what changes. CI fails without it.
- Read the lockfile diff before committing: every changed package must be one you meant to move, or a dependency of one.
- Run the tests of each workspace whose dependencies moved, plus `node --test scripts/dependency-overrides.test.mjs scripts/supply-chain-config.test.mjs` and, for Tauri, `node --test standalone/scripts/tauri-lockstep.test.mjs`.

The PR body lists each package with its old and new version, and anything in the release notes that affects how we use it.
