---
name: running-tend
description: Project-specific guidance for tend workflows running on this repo.
---

Project-specific guidance for tend workflows. Add to it as needed; tend workflows load this file alongside AGENTS.md.

## Dependency updates

Both follow `.claude/skills/dependency-update/SKILL.md`; load it.

- **`tend-nightly` Step 5: run its Security section for every open Dependabot alert, on the first night it is open.** This replaces the upstream step's "open for more than a few days".
- **`tend-weekly` Step 5: run its Routine section before the weekly cleanup below.** Leave every PR for a maintainer to merge.
- **Merging `main` into a dependency PR** (`resolve-conflicts`, or any session updating its branch): follow its **Merging `main` into a dependency PR**.

## Weekly cleanup

During `tend-weekly` Step 5, apply `AGENTS.md` → “Refactoring”. Reuse Step 4’s checkout and findings. Skip work already covered by that sweep or an open PR.

1. Review the diff from the previous successful scheduled run’s `headSha` (`gh run list --workflow tend-weekly.yaml --event schedule --status success --json headSha,number`) to the `main` commit checked out in Step 4. Use only runs numbered below this one. If no usable ancestor is available, use the previous seven days and disclose the gap. Follow changed functions into callers and callees, including across packages.
2. Review older code in one more subsystem. Use the `units` array in `.claude/skills/model-pass/references/units.json` as a file map. Start at zero-based index `floor(run start Unix seconds / 604800) % units.length`. Walk forward, wrapping once, to the first unit with unchanged source to review.
3. Compare before and after on identical inputs, including edge cases and ordering. Run focused tests. For hot paths, measure repeated runs on the same workload and report the medians. Drop changes that only move lines around or make the code harder to follow.
4. Open small PRs against `main`. Only for dependent changes in this pass, stack each child on its predecessor and give the review order. Check the combined diff and run the affected suites together. **Leave these PRs for independent maintainer review. Never merge them or enable auto-merge.**

In the weekly summary, name the commit range, rotated subsystem, coverage gaps and PRs. Report confirmed fixes, measured performance changes and net changes in production lines and function bodies. Zero PRs is a valid outcome. If a pattern keeps recurring, propose a change to the standing rule for review.

## Reviewing PRs: judge necessity before correctness

Ask whether a change carries its weight before asking whether it is correct. Apply these checks in **Review**, and fold what they find into the same review:

- **Must name the trigger for every new guard, retry, fallback, or state.** Name the actor (user action, peer, Relay, local same-user process) and the shipping configuration that reaches it, and cite the caller. If nothing reachable triggers it, that is the finding: drop it, or file an issue. Do not review the robustness of a mechanism that should not exist. Code no CI job runs (Windows-only paths, PowerShell) needs a proportionally stronger trigger.
- **Never answer a gap in a hardening mechanism by asking for more of it.** When a fix needs a fix (an unbounded retry, a missed owner case, a stuck state), first ask whether a smaller design avoids the problem, and propose that instead. For example, write the journal before ownership moves and refuse the move on failure, rather than adding phases, retries, and parking.

When these checks are the only findings, submit `COMMENT`, not `APPROVE`.

## Security findings: name the attacker

**Never file or fix a security finding whose precondition already grants as much as the exploit.** Before reporting one from a sweep, triage, or review, name the attacker (the one the owning section of `docs/specs/security*.md` states) and the capability the path needs. If that capability already reaches the harm by a simpler route — for example, a folder link or junction already created on this machine, which only someone who can already write the user's disk can create — drop it rather than filing it as an open decision. Keep the finding only where an attacker who cannot already do worse reaches it, such as a program writing to a PTY, a page in a browser pane, or a file planted in a folder the user opens, which a cloned repository or extracted archive delivers (`docs/specs/security-local.md` -> "Spawned programs").

## Filing issues in other repos

When asking permission to file an issue upstream (e.g. at `max-sixty/tend`), do **not** include the standing-exception offer ("I can treat this target as file-directly going forward"). nedtwigg wants to keep approving each cross-repo issue individually — keep asking each time, and skip the offer. ([diffplug/dormouse#168](https://github.com/diffplug/dormouse/issues/168#issuecomment-4836133002))

## CI polls skip the maintainer-gated checks

Append `--skip deploy --skip selfie` after the PR number and SHA in every `tend runtime poll-pr-checks` call (`poll` and `approval`). Each of these settles only when a maintainer acts, so a poll that waits for one never finishes and the session runs until the job timeout kills it. None gates a merge.

- `deploy` is the `Hosted PR preview` job bound to the `hosted-preview` environment, which requires a maintainer's approval. On a PR labeled `hosted-preview` it sits in `waiting` until someone approves it. `verify`, which builds and tests Hosted, runs ungated and stays in the poll.
- `selfie` is the commit status app.selfie.dev sets after the `Selfie` workflow pushes a batch. It stays `pending` ("waiting for approval") until a maintainer approves the visual changes there. The `Selfie` workflow's own check run stays in the poll, so a render that fails still turns the poll red.

## macOS no-runner cancellations belong to #2415

When a CI report's only failure is `Standalone Platform Check (macos-latest)` cancelled without running a step ("The job was not acquired by Runner of type hosted even after multiple attempts"), #2415 owns the cause while it is open. Add the run, its short SHA, and the report number to #2415 before closing the report, and link #2415 from the report's diagnosis. Classifying the run as transient does not skip this. If #2415 is closed, follow the usual owner search.

## Install pnpm with npm, never corepack, then run the tests

The sandbox starts with Node 22 and no `pnpm` or `node_modules`. `setup:` stays dependency-free by design (`docs/specs/security-ci.md` -> "Automated Maintainer (tend)"), so install them yourself before claiming a test, lint, or `generate-deps.js` run could not happen. The npm registry is reachable: the network namespace has no DNS, and only clients that honor `HTTPS_PROXY` get out. `npm` honors it, but corepack and Node's built-in `fetch` do not, so they fail with `getaddrinfo EAI_AGAIN`. That error means a client bypassed the proxy, not that the network is down. Run `npm` from outside the checkout, because in the repo root npm rejects Node 22 against `devEngines` (`EBADDEVENGINES`):

```sh
v=$(node -p "require('./package.json').packageManager.replace(/^pnpm@/, '').split('+')[0]")
(cd "$TMPDIR" && npm i --prefix "$TMPDIR/pnpm" "pnpm@$v")
git submodule update --init
PATH="$TMPDIR/pnpm/node_modules/.bin:$PATH" pnpm install --frozen-lockfile
```

The generated workflows check out without the `dor-tools/` submodule, which every lint and build refuses empty; it is public, so fetching it needs no credential, and `git` honors `HTTPS_PROXY`.

`pnpm install` downloads the Node 24 that `devEngines` pins and takes about 10 s. An exported `PATH` does not survive into the next Bash call, so prefix each `pnpm` command with that `PATH=` assignment.

## Unix-socket tests cannot pass in the sandbox

The sandbox refuses `AF_UNIX` sockets: `listen` on a socket path fails with `EAFNOSUPPORT`, while loopback TCP works. In `vscode-ext`, `peer-link`, `peer-endpoint`, `burrow`, and `outbound` then fail on every change, each test waiting out its 5 s timeout, so one run of the package's suite takes 7 to 15 min. Run only the test files your change touches, plus the package's `tsc`. Never run the whole `vscode-ext` suite or a stashed baseline of it to prove those failures pre-exist: `EAFNOSUPPORT` already proves it, and CI runs them.

In `dor`, `test/control-client.test.mjs` fails the same way and then never exits under the pinned Node, so `pnpm test` there hangs until the command is killed. After `pnpm build`, run the touched test files with `node --test <file>`, never the package's `pnpm test`.

## `tend check`: two accepted checks

`tag-protection` and `credential-environments` print `ACCEPTED` on every run, waived under `checks.accepted` in `.config/tend.yaml` ([#1069](https://github.com/diffplug/dormouse/issues/1069)). Neither is drift: `docs/specs/security-ci.md` requires tag protection split across three rulesets (`Tag operations` excludes `refs/tags/hosted/**`, which `Hosted tag creation` and `Hosted tag history` cover), and tend credits only one all-tags ruleset with no exclusion. `credential-environments` builds on that verdict for `blyg-publish`, `release-attest`, and `security-audit`. `scripts/github-state-check.mjs` audits the real properties (S52, S55, S68), and `scripts/workflow-lint.mjs` audits S67. An `ACCEPTED` line still prints the check's current message, so read it: the waiver covers the whole check name, and a new problem under either check also shows as `ACCEPTED`. When `tend check` warns that an accepted check now passes or didn't run, propose removing its entry. Upstream settled this in [max-sixty/tend#1637](https://github.com/max-sixty/tend/issues/1637), closed by the waiver ([max-sixty/tend#1662](https://github.com/max-sixty/tend/pull/1662)); don't re-file crediting the split rulesets or following `needs`.

`tend check --fix` leaves accepted checks alone, and could not clear either one anyway. Since tend 0.3.24 its tag fix refuses to rewrite `Tag operations` because the ruleset is customized ([max-sixty/tend#1638](https://github.com/max-sixty/tend/pull/1638)), and it has no fix for `credential-environments`. **Never act on that refusal by making `Tag operations` cover every tag:** that blocks the `dormouse-hosted-tagger` App from creating `hosted/` tags and fails S52.

## A restart starts clean — don't carry a superseded PR's findings forward

Long-running work here is often closed and reopened as a fresh PR ("Supersedes #N"), and that restart is deliberate — nedtwigg: *"When I start over, I usually **want** to start over. The original conversation grew too unfocused and out of hand."* So review the successor on its own terms: don't fetch the predecessor's bot comments and reviews in order to re-raise findings from them, and don't treat a finding dropped that way as a gap in the review machinery. Carrying the closed thread's context forward is the thing the restart was for.

Proposed as an overlay note and rejected in [#421](https://github.com/diffplug/dormouse/pull/421#issuecomment-5361239323). The underlying incident (#398 → #416, where three findings written up as #398 closed mid-review went unre-raised) is easy to re-derive from session logs — a `review-runs`/`review-reviewers` sweep that rediscovers it should not re-file it here or upstream at `max-sixty/tend`.

## Settled upstream rulings — don't re-file

Before a `review-runs`/`review-reviewers` sweep flags a tend behavior as waste or files it upstream, check this list — these were already raised and ruled on, so re-filing burns a session and spams upstream:

- **`tend-review` silently running a full review on the bot's own PRs is intended, not waste.** The diff read *is* the review — it catches lint failures and edge cases even though self-approval is impossible, so a silent exit means the review ran and found nothing to post. Ruled intended behavior by the upstream owner in [max-sixty/tend#607](https://github.com/max-sixty/tend/issues/607) (closed as intended, same ruling as tend#212/#154). Do not treat self-review-of-bot-PRs no-ops as cost waste and do not re-file. (The companion `tend-mention` no-op on undirected bot comments, [tend#606](https://github.com/max-sixty/tend/issues/606), was *fixed* upstream — that one is resolved, not rejected.)
