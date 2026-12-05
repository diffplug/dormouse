import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { setPlatform } from "dormouse-lib/lib/platform";
import { installPeerSurfaceResponder } from "dormouse-lib/remote/burrow/peer-surfaces";
import type { PlatformAdapter } from "dormouse-lib/lib/platform/types";
import { restoreWindowOrFresh } from "./window-restore";
import { isMainWindow, listenToWindow, resolveWindowLabel } from "./window-label";
import { reopenClosed } from "dormouse-lib/components/wall/reopen";
import { closeTabFromMenu } from "dormouse-lib/components/wall/browser-tabs";
import { invoke } from "@tauri-apps/api/core";
import { setWindowLabel } from "dormouse-lib/lib/workspace-store";
import { seedShellStore } from "dormouse-lib/lib/shell-store";
import { restoreActiveTheme, setThemePaintProfile } from "dormouse-lib/lib/themes";
import { STANDALONE_PAINT_PROFILE } from "./theme-paint-profile";
import App from "dormouse-lib/App";
import "dormouse-lib/index.css";
import { UpdateBanner } from "./UpdateBanner";
import { UpdateDebugModal } from "./UpdateDebugModal";
import { WorkspaceTeardownModalHost } from "./WorkspaceTeardownModal";
import { AppBar } from "./AppBar";
import { UiRestartBanner, UiWatchdogArm } from "./ui-watchdog";
import {
  startUpdateCheck,
  useUpdateState,
  dismissBanner,
  approveUpdate,
  restartToUpdate,
  openChangelog,
  buildDebugReport,
  checkNow,
  updatesPortForBuild,
} from "./updater";

function ConnectedUpdateBanner() {
  const state = useUpdateState();
  // Snapshotted when the modal opens, so a later updater state cannot change
  // the report under the reader.
  const [snapshot, setSnapshot] = useState<{ version: string; error?: string } | null>(null);
  const [body, setBody] = useState<string | null>(null);

  const liveFailure = state.status === 'post-update-failure' ? state : null;

  useEffect(() => {
    if (!snapshot || body) return;
    let cancelled = false;
    buildDebugReport(snapshot.error ?? '', snapshot.version).then((b) => {
      if (!cancelled) setBody(b);
    });
    return () => {
      cancelled = true;
    };
  }, [snapshot, body]);

  return (
    <>
      <UpdateBanner
        state={state}
        onDismiss={dismissBanner}
        onApproveUpdate={approveUpdate}
        onRestart={restartToUpdate}
        onOpenChangelog={openChangelog}
        onCheckNow={checkNow}
        onOpenDebug={() => {
          if (liveFailure) {
            setSnapshot({ version: liveFailure.version, error: liveFailure.error });
          }
        }}
      />
      {snapshot && (
        <UpdateDebugModal
          onClose={() => {
            setSnapshot(null);
            setBody(null);
          }}
          failure={snapshot}
          body={body}
        />
      )}
    </>
  );
}

const BROWSER_DEV_HOST = import.meta.env.VITE_DORMOUSE_BROWSER_DEV_HOST as string | undefined;

async function createPlatform(): Promise<PlatformAdapter> {
  if (BROWSER_DEV_HOST) {
    const [{ BrowserSidecarHost }, { BrowserSidecarAdapter }] = await Promise.all([
      import("./browser-sidecar-host"),
      import("./browser-sidecar-adapter"),
    ]);
    return new BrowserSidecarAdapter(new BrowserSidecarHost(BROWSER_DEV_HOST));
  }
  const { TauriAdapter } = await import("./tauri-adapter");
  return new TauriAdapter();
}

async function bootstrap() {
  // First: several modules below key off which window this is, and the Rust
  // commands are all keyed by the invoking window's label. The lib gets the
  // label too, so `dor list` names the Window that answered
  // (`docs/specs/dor-cli.md` → "Handle Model").
  setWindowLabel(await resolveWindowLabel());
  const platform = await createPlatform();
  // Settings → Network's view of the checks, in the one window that makes them
  // (docs/specs/auto-update.md).
  if (isMainWindow()) platform.updates = updatesPortForBuild();
  setPlatform(platform);
  await platform.init();
  // The Burrow runs in the sidecar, which owns the PTYs but not this
  // webview's view of them: what a pane is called, and how big its xterm is.
  // Installing the responder is what makes those answerable
  // (docs/specs/remote-api.md).
  //
  // After `init()`, not before: the responder asks the Burrow whether there is
  // one at all, and nothing could carry the answer back until the adapter has
  // its listeners. An ask that arrives in the gap goes unanswered, which is
  // what the Burrow's budget is for.
  installPeerSurfaceResponder();
  // Shell detection is a webview -> Rust -> sidecar round trip, so start it now
  // and await it below: it overlaps the dynamic imports and theme restore
  // rather than adding its latency to cold boot.
  const shellsPromise = platform.getAvailableShells();
  // Quit orchestrator (docs/specs/standalone.md §Quit flow). Tauri-only: the
  // browser-dev harness has no Rust quit interception, and quit.ts pulls the
  // Tauri APIs. !BROWSER_DEV_HOST is exactly the createPlatform branch that
  // returned a TauriAdapter.
  if (!BROWSER_DEV_HOST) {
    const [{ initQuitFlow, setQuitConfirmGate }, { openQuitConfirm }, { initWindowClose }] =
      await Promise.all([
        import("./quit"),
        import("./quit-confirm-store"),
        import("./window-close"),
      ]);
    const adapter = platform as import("./tauri-adapter").TauriAdapter;
    initQuitFlow(adapter);
    initWindowClose(adapter);
    // The macOS File menu's Reopen Closed (docs/specs/reopen.md → Reopen verb).
    void listenToWindow("dormouse://reopen-closed", () => { void reopenClosed({ gesture: true }); });
    // The macOS Window menu's Close Window: a tab, else this window
    // (docs/specs/standalone.md → "Application menu").
    void listenToWindow("dormouse://menu-close", () => {
      invoke("menu_close_answer", { tab: closeTabFromMenu() })
        .catch((err: unknown) => console.error("[menu] menu_close_answer failed:", err));
    });
    // A quit or a close with ≥1 running command opens <WorkspaceTeardownModalHost>.
    setQuitConfirmGate(openQuitConfirm);
  }
  const { initAlertStateReceiver } = await import("dormouse-lib/lib/terminal-registry");
  initAlertStateReceiver();
  setThemePaintProfile(STANDALONE_PAINT_PROFILE);
  restoreActiveTheme();

  // Seed the shell store from the active host backend: it restores the
  // persisted selection and publishes it as the default shell, and it feeds the
  // Settings dialog's Shell row. Must complete before resumeOrRestore/render so
  // the first restored pane already spawns with the selected shell. Detecting
  // nothing seeds nothing, which publishes no default — every spawn path then
  // omits `shell` and the sidecar resolves the OS default itself.
  seedShellStore(await shellsPromise);

  // A window Rust just built for a torn-out Workspace boots from the payload it
  // parked, not from disk: it has no snapshot yet (§Tear-out). Everything else
  // restores what the last run left.
  let initialPlans: Awaited<ReturnType<typeof restoreWindowOrFresh>> | null = null;
  let armWorkspaceMoves: (() => void) | null = null;
  if (!BROWSER_DEV_HOST) {
    const [{ bootFromTearOut, followOtherWindows, initWorkspaceMoves }, { initDropCaret }] = await Promise.all([
      import("./workspace-move"),
      import("./workspace-drop-caret"),
    ]);
    initialPlans = await bootFromTearOut(platform);
    armWorkspaceMoves = () => initWorkspaceMoves(platform);
    followOtherWindows();
    initDropCaret();
  }
  initialPlans ??= await restoreWindowOrFresh(platform);
  // Strictly after the restore: arming drains whatever was dropped on this
  // window while it booted, and `restoreWindowOrFresh` installs the Workspace
  // store wholesale (`docs/specs/standalone.md` → "Arrival queue").
  armWorkspaceMoves?.();

  // Only `main` checks for updates and holds the updater capability, so a
  // session whose `main` was closed has no update until it relaunches
  // (docs/specs/auto-update.md).
  if (isMainWindow()) startUpdateCheck();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <AppBar />
      {!BROWSER_DEV_HOST && <UiWatchdogArm />}
      <App
        initialPlans={initialPlans}
        baseboardNotice={<><UiRestartBanner /><ConnectedUpdateBanner /></>}
        dialogHost={<WorkspaceTeardownModalHost />}
        enableBurrow
        multiWorkspace
      />
    </StrictMode>,
  );
}

void bootstrap().catch((error: unknown) => {
  console.error("[dormouse] startup failed", error);
  const root = document.getElementById("root");
  if (!root) return;
  const message = document.createElement("p");
  message.textContent = `Dormouse could not start: ${error instanceof Error ? error.message : String(error)}`;
  const retry = document.createElement("button");
  retry.textContent = "Reload";
  retry.addEventListener("click", () => window.location.reload());
  root.replaceChildren(message, retry);
});
