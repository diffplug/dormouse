import { useEffect, useRef, useState } from "react";
import { Wall } from "dormouse-lib/components/Wall";
import { browserLeafMeta, terminalLeafMeta, toolLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { cfg } from "dormouse-lib/cfg";
import { initPlatform } from "dormouse-lib/lib/platform";
import { initAlertStateReceiver, restoreTerminal } from "dormouse-lib/lib/terminal-registry";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import type { LathPersistedLayout } from "dormouse-lib/lib/lath/persistence";
import "dormouse-lib/wall.css";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { ToolImproveModal } from "dormouse-lib/components/wall/ToolImproveModal";
import { Cursor } from "../demo-cursor";
import { APP_TYPE_SCALE, paintDemoTheme } from "../homepage-demos";
import { builtinFileParams } from "../vscode-demo/scenes";
import { useFramesOnly } from "../demo-frames";
import { RsiHost } from "./rsi-host";
import { TOUR_LENGTH, useDemoStore, useDemoView } from "./chapters";
import { frameAt, IDS, IMPROVE_FACTS, TOOL_PARAMS } from "./rsi-tour";
import { Stage } from "./rsi-stage";
import { CWD, FOLDERVIEW_PORT, FOLDERVIEW_TOOL } from "./project";

const WORKSPACE_ID = "rsi-demo";
/** The room the improve modal takes, its padding included, in app pixels: a
 *  smaller Wall draws it scaled down to fit. */
const MODAL_ROOM = { width: 608, height: 344 };
const noop = () => {};

const preview = (path: string) => ({ ...builtinFileParams(`${CWD}/${path}`), toolPreview: true });

/** The Tool panes, each with a shell that runs its command, and its title. */
const TOOLS: Record<string, [string, Record<string, unknown>]> = {
  [IDS.tool]: [FOLDERVIEW_TOOL, TOOL_PARAMS],
  [IDS.improved]: [FOLDERVIEW_TOOL, TOOL_PARAMS],
  [IDS.code]: ["folderview.js", preview("folderview.js")],
  [IDS.markdown]: ["README.md", preview("README.md")],
};

const row = (...ids: string[]) => ({ kind: "split" as const, dir: "row" as const, children: ids.map((id) => ({ node: { kind: "leaf" as const, id }, weight: 1 / ids.length })) });

/** Every Surface the tour shows, side by side so each page loads; the stage
 *  then minimizes what the reader's frame leaves out. */
const LAYOUT: LathPersistedLayout = {
  version: 1,
  tree: {
    root: {
      kind: "split",
      dir: "col",
      children: [
        { node: row(IDS.terminal, IDS.browser, IDS.tool, IDS.improved), weight: 0.5 },
        { node: row(IDS.agent, IDS.code, IDS.markdown), weight: 0.5 },
      ],
    },
  },
  leafMeta: {
    [IDS.terminal]: terminalLeafMeta(),
    [IDS.agent]: terminalLeafMeta(),
    [IDS.browser]: browserLeafMeta(`localhost:${FOLDERVIEW_PORT}`, { url: `http://localhost:${FOLDERVIEW_PORT}/` }),
    ...Object.fromEntries(Object.entries(TOOLS).map(([id, [title, params]]) => [id, toolLeafMeta(title, params)])),
  },
};

/** The tour's effects on the Wall's own elements, each set by how far the
 *  reader has scrolled through it (`--rsi-fold`, `--rsi-door`): the fold,
 *  and the pages lifted off their terminals. */
const STAGE_CSS = `
[data-rsi-wall] :is([data-door-id], [data-overflow-arrow]) { visibility: hidden; }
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
.lath-leaf[data-rsi-folded] { visibility: hidden; }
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
 * The /rsi demo's Wall: the real Wall on the fake PTY, with every Surface the
 * tour shows (`./rsi-tour.ts`) there from the start, and a stage
 * (`./rsi-stage.ts`) showing the frame for wherever the reader has scrolled.
 * Inactive, as the homepage's demos are, so it never takes the page's
 * keyboard. Past the tour's end the window is the reader's; once they have
 * used it, scrolling back starts it over.
 */
export default function RsiWall() {
  useRestoredTheme(undefined, paintDemoTheme);
  const store = useDemoStore();
  const readerTurn = useDemoView((view) => view.readerTurn);
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const [generation, setGeneration] = useState(0);
  const [host, setHost] = useState<RsiHost | null>(null);
  const [staged, setStaged] = useState(false);
  const [modalBox, setModalBox] = useState<HTMLDivElement | null>(null);
  const [improving, setImproving] = useState(false);
  const [modalScale, setModalScale] = useState(1);
  const [noWorker, setNoWorker] = useState(false);

  useEffect(() => {
    const fake = initPlatform("fake");
    initAlertStateReceiver();
    // The tour's panes change in one frame, or as the reader scrolls: only
    // the reader's own turn moves them in time.
    const animate = cfg.layout.animate;
    cfg.layout.animate = false;
    const rsi = new RsiHost(fake, Object.keys(TOOLS));
    rsi.ready.catch(() => setNoWorker(true));
    // Each Tool's command typed at its shell's first prompt, as a cold
    // restore types it, under a fresh Tool key.
    for (const [id, [, { command }]] of Object.entries(TOOLS)) restoreTerminal(id, { cwd: CWD, shell: "/bin/zsh", command: command as string });
    setHost(rsi);
    return () => {
      rsi.dispose();
      cfg.layout.animate = animate;
      setStaged(false);
    };
  }, [generation]);

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    if (!host || !root || !cursor) return;
    const controller = new AbortController();
    const stage = new Stage(root, cursor, host, setImproving, controller.signal);
    let unsubscribe = () => {};
    let used = false;
    const onPointer = () => { used ||= store.get().readerTurn; };
    root.addEventListener("pointerdown", onPointer, true);
    void stage.loaded().then(() => {
      setStaged(true);
      const show = () => {
        const { x, readerTurn: wasTheirs } = store.get();
        const ended = x >= TOUR_LENGTH;
        // A click in a page reaches only its own document, and leaves the
        // page focused.
        if (wasTheirs && root.contains(document.activeElement)) used = true;
        // Back from a window the reader used: start it over.
        if (used && !ended) {
          controller.abort();
          setHost(null);
          setGeneration((g) => g + 1);
          return;
        }
        cfg.layout.animate = ended;
        store.update({ readerTurn: ended });
        stage.show(frameAt(x));
      };
      unsubscribe = store.subscribe(show);
      show();
    }, (error: unknown) => {
      if (!controller.signal.aborted) console.error(error);
    });
    return () => {
      controller.abort();
      unsubscribe();
      root.removeEventListener("pointerdown", onPointer, true);
      store.update({ readerTurn: false });
      setImproving(false);
    };
  }, [host, store]);

  useFramesOnly(rootRef, readerTurn);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const fit = new ResizeObserver(() => setModalScale(Math.min(1, root.clientWidth / MODAL_ROOM.width, root.clientHeight / MODAL_ROOM.height)));
    fit.observe(root);
    return () => fit.disconnect();
  }, []);

  return (
    <div
      ref={rootRef}
      data-rsi-wall
      className={`relative flex h-full min-h-0 w-full ${readerTurn ? "pointer-events-none [&_iframe]:pointer-events-auto" : ""}`}
      style={APP_TYPE_SCALE}
    >
      <style>{STAGE_CSS}</style>
      {host ? (
        <div className={`flex min-h-0 w-full ${staged ? "" : "opacity-0"}`}>
          <WorkspaceVisibleContext.Provider value={true}>
            <Wall key={generation} workspaceId={WORKSPACE_ID} restoredLathLayout={LAYOUT} initialMode="passthrough" active={false} />
          </WorkspaceVisibleContext.Provider>
        </div>
      ) : null}
      {/* Its transform holds the modal's fixed overlay to the window, and
          lays it out larger than a small Wall so it fits. */}
      <div
        ref={setModalBox}
        className="rsi-modal pointer-events-none absolute left-0 top-0 z-40"
        style={{ width: `${100 / modalScale}%`, height: `${100 / modalScale}%`, transform: `scale(${modalScale})`, transformOrigin: "0 0" }}
      />
      {improving && modalBox ? (
        <ModalContainerContext.Provider value={modalBox}>
          <ToolImproveModal facts={IMPROVE_FACTS} home="/Users/you" onCopy={noop} onOpenTerminal={noop} onOpenPage={noop} onClose={noop} />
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
