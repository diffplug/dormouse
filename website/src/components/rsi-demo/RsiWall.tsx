import { useCallback, useEffect, useRef, useState } from "react";
import { Wall } from "dormouse-lib/components/Wall";
import { terminalLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { initPlatform } from "dormouse-lib/lib/platform";
import { seedSurfaceIds } from "dormouse-lib/lib/surface-ids";
import { initAlertStateReceiver } from "dormouse-lib/lib/terminal-registry";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import type { LathPersistedLayout } from "dormouse-lib/lib/lath/persistence";
import "dormouse-lib/wall.css";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { ToolImproveModal } from "dormouse-lib/components/wall/ToolImproveModal";
import type { ToolImproveFacts } from "dormouse-lib/components/wall/tool-improve-prompt";
import { Cursor } from "../demo-cursor";
import { useDemoTour } from "../demo-tour";
import { APP_TYPE_SCALE, paintDemoTheme } from "../homepage-demos";
import { RsiHost } from "./rsi-host";
import { useRsiChapter } from "./chapters";
import { DOOR_MS, FOLD_MS, TERMINAL_ID, tour } from "./rsi-tour";
import { useFramesOnly } from "../demo-frames";

const WORKSPACE_ID = "rsi-demo";
const noop = () => {};

const LAYOUT: LathPersistedLayout = {
  version: 1,
  tree: { root: { kind: "leaf", id: TERMINAL_ID } },
  leafMeta: { [TERMINAL_ID]: terminalLeafMeta() },
};

/** The tour's effects on the Wall's own elements: the fold, and the Doors it
 *  hides while it swaps panes under cover of it. */
const STAGE_CSS = `
[data-rsi-folding] .lath-host { perspective: 2400px; }
[data-rsi-front] { z-index: 2 !important; box-shadow: -18px 0 40px rgba(0,0,0,.45); }
.lath-leaf[data-rsi-fold] {
  z-index: 1 !important;
  transform-origin: var(--rsi-hinge) 50%;
  transition: transform ${FOLD_MS}ms cubic-bezier(0.65, 0, 0.35, 1);
}
.lath-leaf[data-rsi-fold="folded"] { transform: rotateY(-180deg); }
.lath-leaf[data-rsi-fold]::after {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(90deg, rgba(0,0,0,.15), rgba(0,0,0,.75));
  opacity: 0; transition: opacity ${FOLD_MS}ms ease;
}
.lath-leaf[data-rsi-fold="folded"]::after { opacity: 1; }
[data-rsi-hide-doors] [data-door-id] { visibility: hidden; }
[data-rsi-open] .lath-host, [data-rsi-open] .lath-leaf, [data-rsi-open] .lath-leaf-body { overflow: visible; }
.lath-leaf[data-rsi-door] > .lath-leaf-body > div { overflow: visible; }
.lath-leaf[data-rsi-door] [data-tool-half="terminal"] { visibility: visible !important; }
.lath-leaf[data-rsi-door] [data-tool-half="browser"] {
  transform-origin: 100% 100%;
  transition: transform ${DOOR_MS}ms cubic-bezier(0.65, 0, 0.35, 1), box-shadow ${DOOR_MS}ms ease;
}
.lath-leaf[data-rsi-door="open"] [data-tool-half="browser"] {
  transform: perspective(1400px) translate(-5%, -6%) rotateY(-16deg) rotateX(5deg) scale(.5);
  box-shadow: 0 0 0 2px var(--color-caramel), 0 30px 80px rgba(0,0,0,.7);
}
.lath-leaf[data-rsi-door] [data-tool-half]::after {
  content: attr(data-rsi-label); position: absolute; z-index: 5; pointer-events: none;
  padding: 3px 9px; border-radius: 4px; font: 600 12px/1.2 var(--font-mono); letter-spacing: .02em;
  color: #000; background: var(--color-caramel); box-shadow: 0 2px 10px rgba(0,0,0,.5);
  opacity: 0; transition: opacity 300ms ease;
}
.lath-leaf[data-rsi-door] [data-tool-half="browser"]::after { left: 50%; top: -34px; translate: -50% 0; font-size: 22px; }
.lath-leaf[data-rsi-door] [data-tool-half="terminal"]::after { left: 12px; bottom: 12px; }
.lath-leaf[data-rsi-door="open"] [data-tool-half]::after { opacity: 1; transition-delay: ${DOOR_MS * 0.6}ms; }
.rsi-modal > div { align-items: flex-start; padding-top: 44px; animation: rsi-veil 240ms ease-out both; }
.rsi-modal [role="dialog"] { transform-origin: 18% 0; animation: rsi-modal-in 380ms cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes rsi-veil { from { background-color: transparent; } }
@keyframes rsi-modal-in { from { opacity: 0; transform: translateY(-18px) scale(0.92); } }
@media (prefers-reduced-motion: reduce) {
  .rsi-modal > div, .rsi-modal [role="dialog"] { animation: none; }
  .lath-leaf[data-rsi-fold], .lath-leaf[data-rsi-fold]::after, .lath-leaf[data-rsi-door] [data-tool-half="browser"] { transition: none; }
}
`;

/**
 * The /rsi demo's Wall: the real Wall on the fake PTY, every terminal a shell
 * over the demo's project (`./rsi-host.ts`), and a cursor that tours it
 * (`./rsi-tour.ts`) while it is on screen. Inactive, as the homepage's demos
 * are, so it never takes the page's keyboard. Each tour starts on a fresh
 * Wall and host.
 */
export default function RsiWall() {
  useRestoredTheme(undefined, paintDemoTheme);
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  const [host, setHost] = useState<RsiHost | null>(null);
  const { set: setChapter, readerTurn, setReaderTurn, replays } = useRsiChapter();
  const [modalBox, setModalBox] = useState<HTMLDivElement | null>(null);
  const [improving, setImproving] = useState<ToolImproveFacts | null>(null);

  useEffect(() => {
    const fake = initPlatform("fake");
    seedSurfaceIds(1);
    initAlertStateReceiver();
    const rsi = new RsiHost(fake);
    // For poking at the demo from the console while working on it.
    if (import.meta.env.DEV) (window as unknown as { __rsi: unknown }).__rsi = { rsi, fake };
    setHost(rsi);
    return () => rsi.dispose();
  }, [generation]);

  const again = useCallback(() => {
    setHost(null);
    setReaderTurn(false);
    setGeneration((g) => g + 1);
  }, [setReaderTurn]);

  // The Replay button under the window.
  const firstReplays = useRef(replays);
  useEffect(() => {
    if (replays !== firstReplays.current) again();
  }, [replays, again]);

  // Once the tour ends the Wall's pages are the reader's as they stand, until
  // the window scrolls away or they ask to replay. Never mid-way: the tour's
  // own opening of a page focuses its frame, as a reader's click would.
  useDemoTour(rootRef, cursorRef, async (finger, signal) => {
    await tour({ root: rootRef.current!, finger, signal, host: host!, chapter: { current: null, set: setChapter }, improve: setImproving });
    setChapter(null);
    setReaderTurn(true);
  }, {
    enabled: host !== null,
    threshold: 0.5,
    onStop: () => {
      setChapter(null);
      setImproving(null);
      again();
    },
  });
  useFramesOnly(rootRef, readerTurn);

  return (
    <div ref={rootRef} data-rsi-wall className={`relative flex h-full min-h-0 w-full ${readerTurn ? "pointer-events-none [&_iframe]:pointer-events-auto" : ""}`} style={APP_TYPE_SCALE}>
      <style>{STAGE_CSS}</style>
      {host ? (
        <WorkspaceVisibleContext.Provider value={true}>
          <Wall key={generation} workspaceId={WORKSPACE_ID} restoredLathLayout={LAYOUT} initialMode="passthrough" active={false} />
        </WorkspaceVisibleContext.Provider>
      ) : null}
      {/* Its transform holds the modal's fixed overlay to the window. */}
      <div ref={setModalBox} className="rsi-modal pointer-events-none absolute inset-0 z-40" style={{ transform: "translateZ(0)" }} />
      {improving && modalBox ? (
        <ModalContainerContext.Provider value={modalBox}>
          <ToolImproveModal facts={improving} home="/Users/you" onCopy={noop} onOpenTerminal={noop} onOpenPage={noop} onClose={() => setImproving(null)} />
        </ModalContainerContext.Provider>
      ) : null}
      <Cursor ref={cursorRef} />
    </div>
  );
}
