# Auto-Update Spec

> - See `docs/specs/glossary.md` for Baseboard / Door vocabulary.
> - Owns the standalone updater's lifecycle; the release pipeline that publishes the update manifest it fetches, and the updater's configuration, are `docs/specs/deploy.md`, and the quit orchestrator that drives the install is `docs/specs/standalone.md` §Quit flow.

**Never download or install an update until the user approves its prompt**; the download then runs in the background, the install at quit.

## How it works

On launch the updater, in order:

1. **Must read and clear the post-install marker** (§localStorage) and show its notice; a reported failure suppresses this launch's automatic check and reminders, even after dismissal.
2. Reads the network policy over the Burrow link and, where it allows (`docs/specs/remote-network.md` → "Updates"), calls `check()`: no update is silent, an update raises the approval prompt.
3. Shows the reminder if due, recording `remindedAt`.

**Must follow this approval/download model independently of the notice state.** The states describe the held update, not `UpdateBannerState`; checks and installation belong to their sections below.

| Held update | Event | Next state / effect |
|---|---|---|
| None or offered, unapproved | Successful check finds an update | Offered; release a replaced unapproved handle |
| None or offered, unapproved | Check finds none or fails | Held update unchanged |
| Offered | Approval | Downloading |
| Downloading | Another approval | Join the same download |
| Downloading | Download succeeds | Pending install |
| Downloading | Download fails | Offered; another approval retries |
| Downloading or pending install | Check requested | Keep the approved update; Check now reveals its progress |
| Downloading or pending install | An earlier check answers | Keep the approved handle; release a different returned handle |

**Must coalesce concurrent checks**, recording `checkedAt` on every successful check (§localStorage). The reminder is re-evaluated periodically, reading no policy and never checking, never over an undismissed notice or before the clock is set.

**Never check from a self-host build** (`docs/specs/relay.md` → "Relay origin"): the updater acts only when the webview's baked mode is `hosted`.

### Quit-time install

**Never intercept quit in the updater**: install runs only when `hasPendingUpdate()` is true, after the quit orchestrator's teardown and save/drain steps (`docs/specs/standalone.md` §Quit flow; rationale). **Must install in `main`**, the window the quit walk tears down last and the only one holding `updater:default` (`standalone/src-tauri/capabilities/main-only.json`), so nothing another window could still be writing outlives the install.

Only `main` checks, so only it can hold a download, which lives in its webview's memory: closing `main` discards an approved update, downloading or downloaded, which its close confirmation says (`docs/specs/standalone.md` → "Per-window close"; rationale), except when its last Workspace moves away (`docs/specs/standalone.md` → "Transfer"). **Never close the window from the install**: exiting is `quit_proceed`'s job, after it returns.

**Must skip `install()` in Vite dev mode**, dropping the pending update (rationale), so install is tested from a packaged app.

## Sidecar teardown on Windows

**Must await `kill_sidecar_now` before `install()` on Windows**, so NSIS can replace the sidecar's loaded node-pty modules and ConPTY children (rationale). Rust polls job-wide `try_wait` under a ~5 s cap; a timeout or wait error is logged and the install proceeds without confirmed exit. **Never use the job object's `wait()`**, whose completion message may already have been consumed. macOS and Linux replace open files and skip the step.

## Update notice in the Baseboard

Update status is a text notice in the Baseboard's `notice` slot (`docs/specs/layout.md`), one per updater state (`UpdateBannerState`). The `available` notice carries the approval; a notice's changelog link opens `https://dormouse.sh/changelog/after/<getVersion()>`. **"Restart now" must call `quit_restart`** (`docs/specs/standalone.md` → "Restart"): the quit installs on its way out, then relaunches. A refusal turns a still-shown `downloaded` into `restart-refused`, carrying the host's reason and never "Restart now", since the refusal holds until relaunch; the update stays pending. **Must retain the refusal through dismissal and Check now**, which shows it again.

**Must let every state be dismissed, and never cancel an approved download or install by it**; dismissing an unapproved `available` approves nothing, and Check now may offer it again.

**Must let a manual check publish its empty-result or failure notice only while it still owns the checking notice**, including after the app-version lookup; a later check, approval, or dismissal supersedes it (rationale).

### Threading

**Never put updater knowledge in `lib/`**: every updater module is standalone-only, so the notice reaches the Baseboard as an opaque `ReactNode` slot (`baseboardNotice` → `notice`), and Settings reads the checks through the platform's optional `updates` port (`UpdatesPort`), which only `main` gets, and only in a build that checks.

## Platform behavior at quit

`quit_proceed` runs on every path (`docs/specs/standalone.md` §Quit flow), so app exit is uniform, Windows aside; only the install step differs:

| Platform | Install step |
|----------|--------------|
| Windows | Awaits `kill_sidecar_now`, then `install()` starts the NSIS installer in passive mode and exits the process itself, before `quit_proceed` is reached |
| macOS | `install()` replaces the `.app` bundle in place |
| Linux | `install()` replaces the AppImage in place |

**The app relaunches only on a restart** (`docs/specs/standalone.md` → "Restart"), which a debug build refuses — except that a Windows install always relaunches, by NSIS (`/R`).

## localStorage

`dormouse:update-result`, the post-install marker, cleared on the next launch after reading:

| Scenario | Value written |
|----------|--------------|
| Successful install | `{ "from": "0.4.0", "to": "0.5.0" }` |
| Failed install | `{ "failed": true, "version": "0.5.0", "error": "..." }` |

**Must write the success marker before `install()`**, which never returns on Windows. **Must confirm its target against the running app version on next launch**; a mismatch becomes a failure notice and suppresses the update check. A throwing `install()` overwrites it with a failure entry; an unapproved update writes nothing. **Must ignore corrupt markers**, including invalid field types.

`dormouse:update-check`, the check clock: `{ "checkedAt": number | null, "since": number, "remindedAt": number | null }`, epoch ms — the last successful check, when this machine started counting, and the last reminder. Written by the first launch, tick, or check that finds none, with `since` then; never cleared. A value of the wrong shape counts as none, restarting the clock. A time ahead of the clock is saved as now, the others kept, so a clock set back delays the reminder a week at most.

## Files

| File | Role |
|------|------|
| [`standalone/src/updater.ts`](../../standalone/src/updater.ts) | The updater: check, reminder, approval, download, quit-time install, markers, the `updates` port |
| [`standalone/src/UpdateBanner.tsx`](../../standalone/src/UpdateBanner.tsx) | Each state's notice copy and actions |

## Configuration

`plugins.updater` in `standalone/src-tauri/tauri.conf.json` — the endpoint, the key releases are signed against, the Windows install mode — is `docs/specs/deploy.md` → "Tauri auto-updater". Updater, app-version, update-handle release (`core:resources:allow-close`), and shell-open calls need capability entries; custom Tauri commands need none.
