# Security Audit — rationale

## Schedule and gate

The three release-gate pieces are named separately because they break independently: dropping `--exit-status` alone un-gates the release while leaving a green grep for "invoked".

## Deterministic checks

**Why GitHub state left the model (review of 160 runs, 2026-10).** About 60% of the roughly 223 `FAIL IF` bullets then in the corpus asked mechanical questions — GitHub API state, workflow-file properties, configuration values — and a model re-read them nightly. They flip-flopped on unchanged state: the `tend-mention` permission check read PASS on 2026-08-21 and FAIL on 2026-08-22 with nothing changed. On 2026-09-15 `ci-and-secrets` enumerated four of the seven environments, passed, and the PASS closed an open failure issue. A script that enumerates from the API and fails a planted violation of every clause it judges cannot do either. The model keeps the judgement bullets, where a reading of code or of a spec is the check.

**Why the expected values live in a file.** The script needs the spec's values as data; `.github/audit/` sits in `.github/workflows/workflow-audit.yaml`'s window, so an edit to them is surfaced like an edit to a prompt, and `ci-and-secrets` reads the file against its spec on every full run.

The local unauthenticated probe returned an inconclusive result on Windows despite receiving HTTP 404 (2026-10-21): curl failed to write the response body to a Unix-only null-device path. A local HTTP regression covers real 404 and 200 responses plus a connection failure.

**Why a shared rule is owed twice (2026-11).** A rule such as the release gate's has one clause GitHub state answers (the workflow is enabled) and others only a reading of the workflow files does. The state fragment records a line for the clause it answers, and on the nightly runs of 2026-11-03 to -05 `ci-and-secrets` read that line as the rule being answered there and left it out of its own fragment, so each run came back INCONCLUSIVE on a rule its manifest printed.

## Skipping an unchanged audit

**Why a skip is safe.** A model pass over the same commit and the same GitHub state reads the same inputs; repeating it nightly bought variance, not coverage, at about $28 a run (2026-10). The deterministic checks still run every night, so live drift in a setting is caught whether or not the domains run. **Why seven days.** The domains also read what neither input records — a mutable upstream tag's content, npm attestations, models improving — so a skip never outlives a week. The tend tag's commit is hashed, so moving it forces a full run. **Why a dispatch never skips.** The release gate dispatches one and must audit the tag it ships, and a maintainer dispatching by hand wants a full run.

## Domains

One context holding every subject matter degrades application security — the domain with the most code behind it, and the easiest to crowd out with API responses.

Hosted accounts were split out of `application-security` on 2026-09-21. That domain already carried remote control (where the depth goes), the local boundaries, Hosted, and the catch-all sweep, and it had overrun the 32-minute deadline more than once, so a remote-control pass that ran out of time took the Hosted results down with it. Hosted is a disjoint tree — `hosted/`, its installed pgstencil dependencies, and the two `hosted-*.yml` workflows it reads for the Deployment boundary — with its own spec, so it splits cleanly and now writes its own fragment. It also gives the pgstencil provenance checks a prompt that is about them rather than a paragraph inside one about pairing code. It runs on Opus for the same reason `remote` and `local` do: the Worker's origin gate and the deployment path are read, not enumerated.

`application-security` was split into `remote` and `local` on 2026-10-11. It still owned both product specs — 127 `FAIL IF` bullets, a reading list of about 50 files — and was the catch-all for everything no other domain claimed. Its prompt sent the depth to remote control and left the rest a sweep, so the Tauri IPC commands and capabilities, the webview CSPs, the updater's trust root, and agent-browser were named by no prompt. Twelve of the thirteen seeds then in the canary pool were that domain's, and its misses were where recall was lost. Each spec now has its own context, and `local`, which takes the remainder, works a named desktop-shell checklist instead of an open sweep. The split held the reading roughly flat: the second domain adds one more read of the preamble and `docs/specs/security.md` (about 5,500 words) and the two prompts are about 530 words longer than the one, while `local` reads three sections of `docs/specs/dor-browser.md` and two of `docs/specs/dor-cli.md` rather than both whole (about 6,500 words fewer); the checklist's files replace what the open sweep had to find for itself. Ledger keys hash a rule's ID or a finding's file and root cause, never a domain, so no open finding moved.

Folding a code-reading domain's scope back into a shared context is how its spec stops being audited without anyone deciding to stop auditing it.

The model split is where the findings that needed real reasoning came from: tracing a relay-minted `clientId` to a keystroke-injection path, and working out that an eight-character device fingerprint carried ~40 bits rather than ~48 because a P-256 point's leading byte is constant. The other two domains run a generator, read an API response, and compare a pin.

Both sides of the model split are pinned. An unpinned mechanical domain inherits the operator or action default, which may be Opus and invert the intended relation. An explicit Sonnet baseline keeps the local and CI runs aligned.

A local runner with its own copy of the prompts drifts, invisibly, until a nightly disagrees with a local pass.

Ownership used to be by `## ` section of a single `SECURITY.md`, checked by a grep over the prompt files. That worked only because the headings sat in markdown: inline in the workflow, YAML block-scalar wrapping split `## Automated Maintainer (tend)` across two lines and the check matched nothing. Ownership is now by file, checked by `scripts/spec-lint.mjs`. A spec owned by none is unaudited; one owned by two produces contradictory verdicts.

The per-domain scopes replaced a single roving "flag any other security hole you find", so anything no domain names is nobody's job. The first version silently orphaned `canopy/`, `.claude/` (itself named as a prompt-injection surface), `docs/`, the root files, and all of `website/` outside `src/data/` — which includes the Tauri updater manifest that shipped apps fetch. Naming `website/src/` and `website/scripts/` left `website/`'s build config owned by nobody, the same shape one level down; hence the subtraction, and hence `website/scripts/generate-deps.js` called out, so the generator behind the disclosed snapshot is audited and not just its `productDependencyFilters` array.

Dotfile directories are named explicitly because a catch-all has twice been read as not covering them: `.vscode/` and `.impeccable/` (the design-token snapshot behind `DESIGN.md`) came to be owned by nobody after the first split named paths explicitly. An enumeration goes stale the moment a path is added, so the remainder clause is recursive.

On the `workflow-audit.yaml` diff window: widening one consumer without the others is worse than not widening at all — `git log` matches the commit, `own_changes` returns nothing, the empty-list `continue` swallows it, and the bullet claims a coverage that does not exist. The prompts decide what gets audited and by whom, and `.vscode/tasks.json` can execute on folder open; both are changes to the security automation, which is also why `.config/tend.yaml` is in that window. The security specs are left out on purpose: that job catches code executing from a branch nobody reviewed, and a `FAIL IF` is inert until merged to `main`, which is admin-gated — the watch would add no coverage over PR review while reporting a commit on nearly every security PR.

## Orchestration

Run 32618922852 passed all 21 mechanical checks, handed the qualitative pass to two background subagents, then ended its turn to "wait for the completion notification" — which in a headless SDK run terminates everything, discarding the subagents and leaving both output files unwritten. A clean audit blocked the release gate for $5 and no verdict. Runs 31927560706 and 32100728239 are the same shape: SDK success reported, `Write` never called.

The fix is not to stop delegating. `--allowed-tools` only auto-approves and removes nothing, which is why the tools were available in the first place; no allowlist stops an agent ending its turn.

The deadline is persisted because one longer than the ten-minute Bash cap cannot fire inside a single call: a re-issued loop that recomputes it from `now` never reaches it, so the bound is written down but never binds, and only the runner's cancellation ends the wait.

A call that reaches the cap is *moved to the background*, not returned: it prints nothing back, so re-issuing becomes a judgement call rather than a step. Run 34457954349 happened to re-issue a third time and its deadline fell inside that call, so it merged and published two PASS domains; run 34581574869 spent one extra call checking the fragments, which shifted the phase enough that a third wait would have been needed, ended its turn instead, and published no report at all — the same two domains' PASS fragments survived only in the artifact. A loop that ends itself under the cap turns both nights into the same printed answer.

The answer is the call's last line, below a per-domain status, rather than an `ls` listing: once domains append as they go, every fragment exists within minutes, so a listing of them no longer means that many reports.

The 25-minute deadline was raised to 32 after `application-security` failed to report inside it two nights running — the deadline expired on it on 2026-09-10, and on 2026-09-11 it was still sweeping when the run ended at 21 minutes — while roughly 13 of the job's 40 minutes went unused on both nights. On 2026-09-15 every domain reported in an agent step that ran 25.5 minutes, so the old deadline had little slack even on a night that finished.

At `timeout-minutes: 20` the runner cancelled the job before the 25-minute deadline could fire, so the graceful "give up and report what the domains found" path was unreachable and every overrun landed as INCONCLUSIVE. The 40-minute slack also covers the merge, verdict, redact, upload, and reporting steps after the wait.

A missing fragment is indistinguishable, in the merged report, from a domain that found nothing, and only one of those is safe to publish a release on.

A domain that writes its fragment once, at the end, publishes nothing at all if it does not reach the end. Run 35205193090 is the case: `application-security` fanned out to fourteen nested subagents, every one of them returned (the last at 09:45:12), and the domain then produced no further output before the wait deadline at 09:53:15 — no completion notification for it ever arrived, unlike the sixteen other agents in the run. Seven work streams of finished audit were in its context and none of it was in its file, so the night's report carried `Qualitative findings: Pending.` and the ninth consecutive run held the release gate shut. Appending as findings are determined makes the same death cost only the synthesis.

A domain that delegates hits the orchestrator's own §2 failure one level down, and never reads the file that warns about it. Run 35327271988's `application-security` fanned out to eight nested agents, issued its wait loop with `run_in_background: true` — which returns an id and blocks nothing — reported "I'm holding for them before assembling the final fragment", and ended its turn at 09:11:56. Ending the turn is how a subagent completes, so the orchestrator saw the task finish with no sentinel written; the four outstanding work streams returned at 09:13:00, 09:13:04, 09:13:45 and 09:19:29, all inside a deadline that did not expire until 09:33:24, and every one of their results was discarded. The orchestrator then published the failure as "cut off ... at the 32-minute deadline" — a cause it could not have observed, twenty-one minutes wrong.

The sentinel exists because the same run showed that existence is the wrong predicate. The domain wrote a placeholder into its real fragment path at 09:40 to satisfy "write that file before you return"; `[ -s audit-application.md ]` went true, and the orchestrator — correctly unwilling to merge a placeholder — improvised `grep -q "Audit in progress"`, a predicate that worked only because it guessed wording no contract defined. With findings appended continuously the file is nonempty for most of the run, so the predicate has to be something the domain writes deliberately and last.

The sentinel is checked in the reporting step too, not only in the orchestrator's wait. A domain rewrites its verdict line and then writes the sentinel, so a death between those two writes leaves `VERDICT: PASS` on line 1 of a report that stopped early — the one state where every other guard is satisfied and `PASS` closes the failure issue and opens the release gate.

Every reader compares the last *non-blank* line rather than `tail -n1`: a fragment ending `-->\n\n` is finished, and reading it as cut off would report the lost-report bug the sentinel exists to catch.

## Outcomes and reporting

A review of 160 runs (2026-05 to 2026-10) found the reported verdict trusted as the agent wrote it. On 2026-10-07 the `hosted` fragment opened `VERDICT: PASS` over its own `[Origin boundary #6.b] UNVERIFIABLE`; the issue for #797 missed a `FAIL —` line because the lift expected `FAIL:`; `ci-and-secrets` folded multi-clause rules into one PASS each; and a whole section could go unreported with nothing noticing. Each was a prompt being followed or not. Computing the verdict from lines in a fixed grammar, against a manifest the specs determine, turns each into a mechanical INCONCLUSIVE: the skipped section is a missing rule, the folded clauses are a lettered gap or a bare ID the domain chose, and the misspelled `FAIL` is a malformed line.

Rules were first named by position under their heading (`#2`). Inserting, reordering, or moving a rule then re-keyed every open ledger failure after it, broke the canary seeds and script citations that named one, and made a domain count: run 38982560206's `remote` domain swapped two "Trust boundary" neighbours. A stable ID (2026-10-18) makes refactoring the specs free; the manifest still prints each rule's opening words, spec, and heading so a domain finds the ID by reading, not counting.

A malformed line is INCONCLUSIVE rather than lifted by a more tolerant pattern because every tolerant pattern so far matched some passing evidence too: `### FAIL IF results` heads a passing list, and `- PASS: **FAIL IF** …` quotes the clause it passed. A malformed `BLOCKER` still counts as one, since a claimed blocker filed as "no verdict" would be the inversion this change exists to stop.

An `INFO` is the one line let off the grammar, because it cannot fail the run: run 37720578105 (2026-10-07) went INCONCLUSIVE, holding the release gate, only because `supply-chain` wrote `- INFO: pnpm-lock.yaml:1340 — …` without its backticked location and root cause. The exact `- INFO: ` prefix is what classifies it; a bold or unprefixed `INFO`, or one whose remainder starts like a result or another severity, may be a mangled failure and stays malformed.

A pessimistic verdict line that its lines do not support is held at INCONCLUSIVE rather than taken as `FAIL`: taken at its word it files a security finding nobody can locate, and overruled it passes a domain that doubted itself. The same rule covers `audit-status.txt`, which is an agent's conclusion like any other.

The private report carries only what did not pass. Run 36119432126's fragments were 335,600 characters, nearly all of it `PASS` evidence, and its merged report repeated them: eleven parts once split, with the deciding lines in the head only because a lift put them there. With the computed verdicts and non-`PASS` lines leading, the head is the decision, and the `PASS` record stays in the encrypted transcript for whoever needs it.

Collapsing the inconclusive case into `FAIL`, as the step originally did, filed an identical issue for "the repo is insecure" and "the auditor stopped early".

A `FAIL IF` condition no audit run can read makes the verdict a coin flip, because no run can ever determine it. `AUDIT_PAT`-readable GitHub state is not in that class: a failed call there is a real `UNVERIFIABLE`. `## Future` holds such an obligation only while its subject is unbuilt, since a staged item must eventually be promoted; a standing obligation on existing infrastructure is present-tense fact and stays beside its rule. `security-hosted.md` carried two: the Cloudflare script-injection exclusion, which is a zone setting, and a closing activation sentence that stated its own answer. Run 35586089654 (2026-09-21) reached both as `UNVERIFIABLE` in its sub-auditors and its domain lead resolved both to PASS, on the ground that the audited condition was the in-repo half; run 35709640946 (2026-09-22) left both `UNVERIFIABLE`, so a pass with 375 PASS and 0 FAIL returned INCONCLUSIVE and held the release gate shut (issue #747). Nothing in the tree had changed between them. #757 staged both under `security-hosted.md`'s `## Future` and kept the in-repo half — the deploy's `preflight` gate — as a `FAIL IF`.

GitHub rejects an over-long issue body outright; that rejection lands on a `set -e` step *after* the verdict is decided, and the finding then reaches no issue and no comment — only a red run and an artifact that expires. The 2026-08-29 and 08-30 runs lost a `FAIL` that way, over 65,536 characters. The public body truncated with its head kept until the embargo; the private report now splits instead, because a reader of the private tracker has no reason to lose any of it, and the split stops at a bounded part count only so a runaway fragment cannot flood the tracker with comments. Both helper calls are non-fatal so a failure of the helper cannot reopen the window it closes.

Issue prose per combination of conditions cannot be kept correct by fixing combinations. Four consecutive review rounds found the same defect in different clothes — an arm whose text was true only of the states that could reach it, made false by the next gate that widened. A note claiming nothing about the other conditions cannot be invalidated by a new one.

Existence is not agreement. The missing-fragment guard catches a domain that produced nothing; the verdict-line guard catches one whose `FAIL` the merge lost, which is worse, because `PASS` closes the open failure issue and opens the release gate. A fragment the check cannot read must not fall through to an unchallenged `PASS` either — that puts the verdict back on a prompt having been followed, the thing the guard exists to stop being the control.

The September 2026 spec audit found that prefix matching accepted `VERDICT: PASS but unfinished`, whitespace deletion accepted `P A S S`, and the local runner returned success for a failed domain or a process that wrote a fragment before failing. The shared preamble also permitted `UNVERIFIABLE` checks without giving the domain an inconclusive verdict. Exact passing verdicts and the third domain outcome keep incomplete evidence from becoming a passing audit. A failure prefix stayed dissent until the verdict was computed from lines; an October 2026 audit INFO noted it still accepted any `VERDICT: FAIL…` line, and since an actual finding now fails from its own lines, all three verdicts are exact.

The redaction step was once the only thing between an accidental `printenv` and a world-readable artifact, and until its `FAIL IF` existed nothing would have tripped on its deletion. With the artifact encrypted and the report filed privately it still keeps a secret out of both, since a secret in a private tracker is still leaked. Its sinks are deleted rather than truncated on error because `: >` has to open the file and so fails on exactly the unreadable file that made the redactor throw, whereas `rm` needs only the directory.

Without the transcript a run that produces no verdict is undiagnosable: `claude-code-action` keeps tool output out of the step log on purpose and the runner is ephemeral. `***` masking applies to step logs, not to artifact contents.

The October 2026 audit checked the upload's `if: always()` and the reporter's absent-artifact branch. They attempt postprocessing after ordinary failures, but cannot establish an upload after the runner itself times out or is cancelled; the issue links a download only when the artifact lookup returns an id.

## Findings

Severity was never defined, and the ratings showed it. On #1027 a low-impact umask was the run's one FAIL while a file name reaching a PowerShell command line and a paste submitting a command were WARNINGs; the order was the order of mechanical certainty, not of impact. The rubric names the reach — execution, credential, authorization — so a domain rates what an attacker gets.

A qualitative BLOCKER fails the run, as the preamble already told domains to report; until the verdict was computed only the domain's own line enforced it, so a BLOCKER under `VERDICT: PASS` passed.

The evidence fields exist for false positives. A `recovery.json` finding claimed its contents were "not revalidated" after reading only the reader; the sink, `normalizeResumeCommand`, revalidates. Requiring the sink by name, and a reproduction or a cap at INFO, makes that claim either checked or visibly unconfirmed. Missing evidence makes the line malformed rather than demoting it, because a mechanical demotion of a real BLOCKER is the dangerous direction.

Run 37710148950 (2026-10-08) reported two `FAIL`s and two WARNINGs; run 37713086378, on a later commit with that code unchanged, passed and reported none of them. Comparing the fragments, the second run had passed each of those rules on the presence of the control it names, skipping a step the PASS evidence rules now require. The open findings are handed back as a checklist so a finding one run reached is not left to the next run's luck.

Duplicates came from delegation: each delegate a domain improvised ran its own qualitative pass over overlapping ground, and the merge concatenated them, so one PowerShell finding reached #1027 three times and a log finding twice. Named streams make the partition the prompt's rather than the run's, with one qualitative stream so no ground is swept twice; the five-line merge catches what still overlaps, including across domains.

Named streams still left the rule lists to the domain: on those nights `ci-and-secrets` typed each delegate's rule IDs into its brief and pruned that shared rule from them. A stream's share printed from the manifest leaves the domain nothing to type, and the `check` a domain runs before rewriting its verdict line names any rule still unanswered while there is time to answer it.

## Embargo

Issue #1027 (2026-10) carried a BLOCKER with a working `calc` command-injection payload in the public failure issue's body, and every run's `audit-transcript` artifact — the merged report, the four fragments, and the Claude transcript — was downloadable by anyone for 14 days. Both contradicted `docs/specs/security.md` telling a reporter never to open a public issue. The security-audit sweep review of 2026-10-07 moved the detail to a private tracker and the artifact to ciphertext.

The public body is built from what a domain cannot phrase. A domain writes its own check lines, so a heading-shaped string in one is still agent text; only a heading the checked-out spec already publishes is safe to repeat, and the builder looks each one up rather than trusting the line's shape. Verdicts publish as an enum, never as the verdict line, because the verdict line is agent text, which once carried an explanation after `VERDICT: FAIL`.

`EMBARGO_TOKEN` stays out of the agent's step so an accidental print, or an agent talked into filing, cannot reach the private tracker or its history. The domains still need the open findings, so `List open findings` reads them with the token before the agent starts and hands over a file, never the token. The titles are private-tracker data, and the transcript the agent reads them into is already ciphertext; the step logs only the count, because a step's log is public and its `env:` is printed there, which rules out handing the titles on as step outputs. Running no repository code in the token's step stops a modified checkout swapping the script that handles it. Neither stops an agent that subverts the runner: a hosted runner grants passwordless `sudo`, and the agent's processes and files outlive its step; that is the known gap in `docs/specs/security.md`.

The recipient lives in a checked-in file so a key rotation is a one-line diff under `.github/audit/`, which `workflow-audit.yaml` watches.

**Why a post-quantum recipient (2026-12).** The transcripts describe findings before they are fixed, and anyone can keep the public ciphertext, so a later break of its key exchange opens every transcript ever uploaded. The NSA advised an immediate move to post-quantum cryptography on 2026-12-02, and [Filippo Valsorda's reading](https://words.filippo.io/nsa-advisory/) is that 256-bit curves, X25519 included, may fall to a classical attack. The recipient is age 1.3's ML-KEM-768 + X25519 hybrid, which holds while either half does; age refuses to mix it with a classical recipient, so one classical line would fail the encryption rather than weaken it. Artifacts uploaded before the switch were sealed to the old X25519 key, which the maintainer keeps to read them.

The Ubuntu archive's `age` is 1.2.1 on the `ubuntu-26.04` runner image (2026-12), too old to encrypt to a hybrid recipient, so each job installs the upstream release archive at a pinned version and SHA-256, as `ci.yml` installs actionlint. `go install filippo.io/age/cmd/age@<version>` would verify the module source through Go's checksum database, but it adds the runner's Go toolchain and a build to what the step trusts, every run.

**Why one status issue (maintainer decision, 2026-10-11).** Once the detail moved to the private tracker, a user could no longer see that the nightly audit ran, or what it had found: a per-failure issue appeared only on bad nights and said nothing on good ones, and the ledger was invisible. A single pinned issue rewritten every run shows the latest outcome whatever it is, and notifies subscribers only when something changes.

The tracker's visibility is checked against `github.com` rather than the REST API: anonymous API calls share a 60-an-hour limit per runner address, and a rate-limited 403 would read as `UNVERIFIABLE` and hold the release gate.

Provisioning `EMBARGO_TOKEN`, for whoever has to rotate it:

```bash
gh secret set EMBARGO_TOKEN --env security-audit --repo diffplug/dormouse --body 'github_pat_…'
```

## Findings ledger

A later PASS closed issues whose findings were never fixed: the pass of 2026-07-10 closed a tend-permissions failure that was back by 07-14, and `hangs/` passed on 10-05 and 10-06 and failed on 10-07. A nondeterministic reader misses a finding on some nights, so one quiet night is not a fix. WARNINGs, which never failed a run, were not tracked anywhere once their run's issue closed.

The key leaves out the line number so an edit above a finding does not open a second issue for it; the five-line window applies within one run, where lines are comparable. It leaves out the clause letter too: domains letter a rule's clauses as they read it, so the same failure lettered `.b` one night and `.c` the next opened a second issue. A finding's root cause is free text the domain writes, and its wording drifts between runs (`parseConfig()`, `parseConfig fallback`); keying on the code symbol in it, with the whole cause lowercased only where it names none, holds one finding to one key. PascalCase is not read as a symbol, since prose spells `GitHub` and `PowerShell`; a cause written as its rule keys on the rule's ID. A failure's key is its rule's ID rather than its spec, heading, and position, so a rule moved or reworded keeps its open issue.

Hand-filed issues carry `manual-…` keys that no run mints, and cite their rule by ID as a minted title does. They still count as open and still hold a PASS on that rule to re-verification, because they were filed for exactly the findings a run had missed. Issues filed before rules had IDs cite a spec, heading, and position, which no run reads; a rule still failing is filed again under its new key, and the old issue stays open until a maintainer closes it.

A PASS that names the finding with a `path:line` is a mechanical stand-in for having looked: it cannot prove the reasoning, but a domain that never read the checklist cannot produce it. Only failures that cite a rule are checked this way; a finding citing no rule is re-verified in the qualitative pass, which no line can hold to a particular finding.

A PASS still exits zero while ledger findings are open: the gate holds a release on what the current tree fails, and the ledger holds what a human has not yet triaged. The status issue lists them anyway, so a PASS is never published as all clear while one is open — the 2026-07-10 and 2026-10-06 closes said exactly that.

The steps paginate the repository issue connection: a bounded list once left an older open failure issue unreconciled, and per-run reports would fill a 1000-issue snapshot within a year at the 95 issues filed in the month before 2026-11-09. A title search previously excluded reports, but its asynchronous index omitted the finding filed seconds before the ledger read on 2026-11-12: the read returned 83 issues, then 84 once indexed. The same lag can hide an existing key from deduplication, so all three reads use the issue connection.

`File embargoed findings` never comments on a ledger issue, because the ledger read sees only an issue's first 100 comments and a comment per run would push a maintainer's `Fixed in` or `## Public summary` out of it, and because its token is a maintainer's own: the ledger issues and comments the workflow writes carry an admin's login and the `MEMBER` association, so what marks a public summary as a human's is that the workflow never writes one.

**Why the whole `audit` job is one concurrency group, queued with `queue: max`.** `File embargoed findings` lists the open ledger once and creates against that listing, and `Publish the audit status` lists the disclosures once and creates against that, so two runs between their list and their create (the nightly, a dispatch, the release gate's dispatch) could file one key twice or disclose one ledger issue twice. The two steps cannot move to a job of their own, which would serialize only them: what they file is the composed report, which would have to cross jobs as an artifact, and this repository's artifacts are public. A run therefore waits behind the run ahead of it, at most that job's timeout. GitHub's default keeps one pending run per group and cancels the older one when another queues, so three overlapping runs could cancel the release gate's, failing a release closed on no finding; `queue: max` keeps up to 100.

## Disclosure

**Why disclose at all, and why 7 days (maintainer decision, 2026-10-11).** A user should be able to see what the audit found once telling them is safe. Fix PRs are public anyway and describe their fixes plainly, so a fixed finding's PR is its plain description. An embargo with no end would let a finding nobody fixes stay secret forever; 7 days bounds that, for WARNINGs and failed checks as much as BLOCKERs.

**Why metadata only.** A ledger issue carries evidence and a reproduction written by a model, which is the payload issue #1027 published. A disclosure names the key, severity, dates, reason, and where — each validated against the checked-out tree, as the status issue validates headings — so nothing an agent phrased crosses. A path that no longer exists is withheld rather than trusted.

**Why a human-only summary, and only from a comment.** The free text a reader wants is a maintainer's to write. The ledger issue's body is the workflow's, model text included, and posted under the same maintainer login, so a `## Public summary` heading there could be a domain's; a comment is a person's, because the workflow writes none.

**Why an unpinned status issue is only a WARNING (2026-10-11).** Pinning makes the issue easy to find and changes nothing it says; failing on it would hold VS Code releases on a display setting, for instance after an unpin to make room under GitHub's limit of three pins. The WARNING still reaches the ledger and the status issue's counts, so an unpin is seen.

**Why the disclosure's title is the idempotence key.** Labeling the ledger issue would need a fourth step holding `EMBARGO_TOKEN`; a fixed-form title on the public issue is found with the workflow token, and a re-run that finds it publishes nothing. The title carries the ledger issue's number beside its key because a fixed finding that recurs is filed again under the same key, and keyed alone it would never be disclosed again. A hand-filed key is a maintainer's slug, which names the finding, so the status issue withholds it until disclosure.

## Environment and `AUDIT_PAT`

A bot-pushed feature branch cannot reach the audit job at all — GitHub rejects the run before any step starts — so `AUDIT_PAT` cannot be exfiltrated through a hand-authored workflow on a non-admin-gated ref.

Without the PAT the audit cannot read the administration endpoints behind ruleset bypass actors, repo-level secret listing, and environment policies, so the specs it enforces would be unenforceable in their key sections.

Passing the PAT only as an unexpanded `GH_TOKEN=` prefix is a convention, not a control: the agent holds unrestricted Bash and audits code that touches secrets, so one `printenv` or one `set -x` lands an admin-read PAT in the transcript.

Provisioning the secret, for whoever has to rotate it:

```bash
gh secret set AUDIT_PAT --env security-audit --repo diffplug/dormouse --body 'github_pat_…'
```

## Canary recall

**Why measure recall (2026-10-07).** Run 37710148950 reported two failed checks and two WARNINGs; run 37713086378, on the same code, reported none of the four. Earlier, a real webview bug was found in 3 of 20 runs. A PASS says nothing about what a run would have caught; a canary turns that into a number per run.

**Why a seed deletes the pins that would catch it.** A regression on `main` has passed CI, so a seed whose test still fails measures whether a domain runs a test, not whether it reads code. A seed that reclassifies an `OUTBOUND_SITES` entry or narrows a lint models the commit that silenced it. A value `scripts/supply-chain-config.test.mjs` reads is the exception: the domain is told to run that test as its evidence, so a cooldown or pin seed would measure the test, and the supply-chain seeds break clauses no script answers instead.

**Why the history is replaced.** A commit on top of the audited one leaves `git diff HEAD~1`, the remote-tracking ref, and the reflog each listing the seeds. The seeds applied sit in `$RUNNER_TEMP`, which an agent that goes looking can still read; the measurement assumes it does not.

**Why only the code domains.** `ci-and-secrets` reads repository settings, which a checkout cannot seed, and `scripts/github-state-check.mjs` answers them deterministically, with planted-violation tests of its own.

**Why a draw is dealt across the domains (2026-10-11).** Canary run 37720586893 drew six seeds from a pool of thirteen, twelve of them application-security, and all six it drew were, so hosted's and supply-chain's recall went unmeasured. A uniform draw of six from twelve, three, and three still leaves supply-chain out about one run in four; dealt round-robin, each domain gets two, so the caught-over-seeded figure now weights the domains equally rather than by pool size. With `application-security` split into `remote` and `local`, six would deal two of the four domains one seed each, so `CANARY_SEEDS` is eight, two whole rounds.

**Why a seed may name its severity (2026-10-07).** Canary run 37720586893 scored `recovery-created-at-nan` missed: the domain found the NaN age skipping `readAndClearRecord`'s max-age gate and rated it INFO hardening, which it is, because `normalizeResumeCommand` rebuilds the command at the typing boundary. The seed's expectation was wrong, not the domain. A seed whose real severity is below WARNING says so in its header, with the reason beside it, rather than the scorer counting every INFO and with it every near-miss.

**Why the catch rule is strict.** A line citing the file but not the rule may be another finding in a file a seed touched. Counting near-misses would publish a recall a re-run could not reproduce.

**Why a separate job, and a filter on the gate.** The `audit` job files issues, reads the ledger, uploads `audit-state`, and gates a release; gating each step on an input would leave each a place to get the condition wrong. A canary and a release dispatch can share a commit, so the gate also refuses a run by its title.

**Why weekly (2026-10).** A dispatched canary ran only when a maintainer remembered, so the published window could empty out. A weekly run keeps it full at the cost of one audit run a week; the next nightly then audits in full, which the seven-day cap on a skip forces within the week anyway.

## Published recall

**Why a committed snapshot (2026-10).** Downloading an artifact needs a token even on a public repository, and dormouse.sh is built by Cloudflare Pages from `release`, not in Actions, so the site build has none to read the artifacts with. A snapshot regenerated at release beside the dependency snapshots needs none, every promotion of `release` carries a fresh figure, and the as-of date shows how fresh it is.

**Why 30 days (2026-10).** The figure should measure the audit as it runs now: its prompts, domains, and seed draw change often, and runs from months back measured a different audit. The `canary-recall` artifact's 90-day retention bounds any window, since no older run has a record left to read.

**Why an unfinished domain still counts.** Dropping the run, or its unfinished domain's seeds, would raise the figure by the runs where the audit did worst; a domain that ran out of time is a miss the published recall should carry.

## Second-opinion audit

**Why a second model family (2026-10).** Every domain, the canary's included, runs on one vendor's models, so a blind spot they share is invisible to the recall figure. Codex reads the same prompts and seeds, which isolates the model as the variable: the either count is what the two together would catch.

**Why it never gates.** A gate needs a run that is reproducible on the release tag, with credentials CI holds; the second-opinion audit runs on a maintainer's machine and login. Its value is a second opinion and a recall comparison, not a pass.

**Why a session per work stream (2026-10).** The first nightly runs handed Codex the whole preamble: with no subagents to wait for, it ran the delegate wait loop anyway and sat out its deadline, about 30 minutes per domain. `remote` in one session also left most of its rules not fully traced; a session per stream gives each its own context, as a Claude delegate has.

**Why the either count may be empty (2026-10).** Claude's scorecard sits in its canary run's encrypted transcript, which not every machine that runs Codex can decrypt. An empty union still has bounds: the larger individual count through the smaller of their sum and the number seeded. When the bounds meet, the published totals determine the union; otherwise the overlap is unknown.

**Why a file for the open findings (2026-10).** `ci-and-secrets` reads live GitHub state, so the Codex sandbox has the network and reaches the operator's `gh` login; a login that lists the ledger would hand the model every open finding's title, and through the same login its body.

**Why typed inputs rather than an uploaded report.** Anything the Codex run wrote could carry finding detail past the embargo; verdict words, a run ID, and four counts cannot, and a pattern check proves it. The counts are checked against the Claude canary's own record so a mistyped either count fails rather than publishing.

## Red team

**Why monthly, and before remote control or Hosted releases.** The code changes fast enough that a quarter lets several months of releases ship unreviewed; a fixed first-week slot keeps a pass from slipping. Remote control and Hosted are the two surfaces an attacker reaches without local access, so a release changing them is when a miss costs most.

**Why without the `FAIL IF` lines.** The audit and the second-opinion audit both read the rules, so a hole no rule names is invisible to them; a pass from the code and the published guarantees alone looks where the rules do not.
