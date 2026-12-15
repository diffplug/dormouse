import { useEffect, useRef, useState } from "react";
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
import { APP_TYPE_SCALE, paintDemoTheme } from "../homepage-demos";
import { RsiHost } from "./rsi-host";
import { useDemoStore, useDemoView } from "./chapters";
import { TERMINAL_ID, TourRunner } from "./rsi-tour";
import { useFramesOnly } from "../demo-frames";

const WORKSPACE_ID = "rsi-demo";
const noop = () => {};

const LAYOUT: LathPersistedLayout = {
  version: 1,
  tree: { root: { kind: "leaf", id: TERMINAL_ID } },
  leafMeta: { [TERMINAL_ID]: terminalLeafMeta() },
};

/** The tour's effects on the Wall's own elements, each set by how far the
 *  reader has scrolled through it (`--rsi-fold`, `--rsi-door`): the fold, the
 *  Doors it hides while it swaps panes under cover of it, and the pages lifted
 *  off their terminals. */
const STAGE_CSS = `
[data-rsi-folding] .lath-host { perspective: 2400px; }
[data-rsi-front] { z-index: 2 !important; box-shadow: -18px 0 40px rgba(0,0,0,.45); }
.lath-leaf[data-rsi-fold] {
  z-index: 1 !important;
  transform-origin: var(--rsi-hinge) 50%;
  transform: rotateY(calc(var(--rsi-fold) * -180deg));
}
.lath-leaf[data-rsi-fold]::after {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(90deg, rgba(0,0,0,.15), rgba(0,0,0,.75));
  opacity: var(--rsi-fold);
}
[data-rsi-hide-doors] [data-door-id] { visibility: hidden; }
[data-rsi-open] .lath-host, [data-rsi-open] .lath-leaf, [data-rsi-open] .lath-leaf-body { overflow: visible; }
.lath-leaf[data-rsi-door] > .lath-leaf-body > div { overflow: visible; }
.lath-leaf[data-rsi-door] [data-tool-half="terminal"] { visibility: visible !important; }
.lath-leaf[data-rsi-door] [data-tool-half="browser"] {
  transform-origin: 100% 100%;
  transform: perspective(1400px) translate(calc(var(--rsi-door) * -5%), calc(var(--rsi-door) * -6%))
    rotateY(calc(var(--rsi-door) * -16deg)) rotateX(calc(var(--rsi-door) * 5deg)) scale(calc(1 - var(--rsi-door) * .5));
  box-shadow: 0 0 0 calc(var(--rsi-door) * 2px) var(--color-caramel), 0 30px 80px rgba(0,0,0,calc(var(--rsi-door) * .7));
}
.lath-leaf[data-rsi-door] [data-tool-half]::after {
  content: attr(data-rsi-label); position: absolute; z-index: 5; pointer-events: none;
  padding: 3px 9px; border-radius: 4px; font: 600 12px/1.2 var(--font-mono); letter-spacing: .02em;
  color: #000; background: var(--color-caramel); box-shadow: 0 2px 10px rgba(0,0,0,.5);
  opacity: var(--rsi-label);
}
.lath-leaf[data-rsi-door] [data-tool-half="browser"]::after { left: 50%; top: -34px; translate: -50% 0; font-size: 22px; }
.lath-leaf[data-rsi-door] [data-tool-half="terminal"]::after { left: 12px; bottom: 12px; }
.rsi-modal > div { align-items: flex-start; padding-top: 44px; }
`;

/**
 * The /rsi demo's Wall: the real Wall on the fake PTY, every terminal a shell
 * over the demo's project (`./rsi-host.ts`), and a cursor that plays the tour
 * (`./rsi-tour.ts`) to wherever the reader has scrolled. Inactive, as the
 * homepage's demos are, so it never takes the page's keyboard. Scrolling back
 * over something the tour did starts a fresh Wall and host, replayed to there.
 */
export default function RsiWall() {
  useRestoredTheme(undefined, paintDemoTheme);
  const store = useDemoStore();
  const readerTurn = useDemoView((view) => view.readerTurn);
  const rewinding = useDemoView((view) => view.rewinding);
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  const [host, setHost] = useState<RsiHost | null>(null);
  const [modalBox, setModalBox] = useState<HTMLDivElement | null>(null);
  const [improving, setImproving] = useState<ToolImproveFacts | null>(null);
  const [noWorker, setNoWorker] = useState(false);

  useEffect(() => {
    const fake = initPlatform("fake");
    seedSurfaceIds(1);
    initAlertStateReceiver();
    const rsi = new RsiHost(fake);
    rsi.ready.catch(() => setNoWorker(true));
    setHost(rsi);
    return () => rsi.dispose();
  }, [generation]);

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    if (!host || !root || !cursor) return;
    const controller = new AbortController();
    const at = { x: root.clientWidth * 0.7, y: root.clientHeight * 0.85 };
    cursor.style.opacity = "0";
    cursor.style.translate = `${at.x}px ${at.y}px`;
    const runner = new TourRunner(
      { root, cursor, host, signal: controller.signal, improve: setImproving, ids: {}, at, glides: new Map(), typed: new Map() },
      () => {
        controller.abort();
        store.update({ rewinding: true, readerTurn: false });
        setImproving(null);
        setHost(null);
        setGeneration((g) => g + 1);
      },
      (caughtUp, ended) => {
        // The reader's own pointer is the only one in their turn.
        if (ended) cursor.style.opacity = "0";
        store.update(caughtUp ? { readerTurn: ended, rewinding: false } : { readerTurn: false });
      },
    );
    let unsubscribe = () => {};
    // The first shell comes up a moment after the Wall: start then.
    void host.whenShell(TERMINAL_ID).then(() => {
      if (controller.signal.aborted) return;
      const seek = () => runner.seek(store.get().x);
      unsubscribe = store.subscribe(seek);
      seek();
    });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [host, store]);

  useFramesOnly(rootRef, readerTurn);

  return (
    <div
      ref={rootRef}
      data-rsi-wall
      className={`relative flex h-full min-h-0 w-full transition-opacity duration-200 ${readerTurn ? "pointer-events-none [&_iframe]:pointer-events-auto" : ""} ${rewinding ? "opacity-30" : ""}`}
      style={APP_TYPE_SCALE}
    >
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
      {noWorker ? (
        <p className="absolute inset-0 z-50 flex items-center justify-center bg-app-bg p-8 text-center text-sm leading-relaxed text-app-fg">
          This demo serves its pages from a service worker, which this browser won't run here. Open the page in a browser tab to play it.
        </p>
      ) : null}
    </div>
  );
}
