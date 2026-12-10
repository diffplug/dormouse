import { useEffect, useRef, useState, type Ref } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { Wall } from "dormouse-lib/components/Wall";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { initPlatform } from "dormouse-lib/lib/platform";
import { initAlertStateReceiver, restoreTerminal, toggleSessionTodo } from "dormouse-lib/lib/terminal-registry";
import { seedLaunchedCommand, seedTerminalManualCwd } from "dormouse-lib/lib/terminal-state-store";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import "dormouse-lib/wall.css";
import { APP_TYPE_SCALE, disposeDemoSessions, paintDemoTheme } from "../homepage-demos";
import { DemoStopped, Finger, offsetWithin } from "../pocket-demo/finger";
import { attachViewerTools } from "../homepage-viewers";
import { CWD, ran, SCENES, type SceneName } from "./scenes";

/**
 * The real Wall inside a homepage demo, on the fake PTY, showing one
 * scene from `./scenes.ts`. The window around it is `inert`, and the Wall is
 * mounted inactive so it never takes the homepage's keyboard or focus.
 */
/** Which part of the window-wide Baseboard a Wall draws, as the standalone
 *  window splits it beside a sidebar: the sidebar, at the window's far left,
 *  has the command-mode hint and no controls; main, the reverse. */
export type BaseboardPart = "whole" | "sidebar" | "main";

export default function VsCodeDemoWall({ scene: name, baseboard = "whole" }: { scene: SceneName; baseboard?: BaseboardPart }) {
  useRestoredTheme(undefined, paintDemoTheme);
  const scene = SCENES[name];
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  // Set up before the Wall mounts, so its terminals spawn onto their scenarios.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const fake = initPlatform("fake");
    const disposeOwn = () => disposeDemoSessions(fake, Object.keys(scene.sessions));
    disposeOwn();
    initAlertStateReceiver();
    for (const [id, { command, data, ports, title }] of Object.entries(scene.sessions)) {
      const named = title === undefined ? "" : `\x1b]0;${title}\x07`;
      if (data !== undefined) fake.setScenario(id, { name: command, chunks: [{ delay: 0, data: ran(command) + named + data }] });
      if (ports) fake.setOpenPorts(id, ports);
      if (data === undefined) {
        seedTerminalManualCwd(id, CWD);
        seedLaunchedCommand(id, command);
      }
    }
    // A TODO lives in the alert host, which knows a Session once it spawns.
    const stopTodos = fake.onPtySpawn(({ id }) => {
      if (scene.sessions[id]?.todo) toggleSessionTodo(id);
    });
    // Its viewers' shells wait for their panes' spawns, so they come first.
    const toolIds = Object.entries(scene.layout.leafMeta ?? {}).filter(([, meta]) => meta.component === "tool").map(([id]) => id);
    let cancelled = false;
    let detach: (() => void) | undefined;
    if (scene.viewers) {
      disposeDemoSessions(fake, toolIds);
      void attachViewerTools(fake, toolIds).then((release) => {
        if (cancelled) {
          release();
          return;
        }
        detach = release;
        // Each Tool's terminal made here as a cold restore makes it, so its
        // run is typed at its shell's first prompt under a fresh Tool key; a
        // named shell, so the key's launch line has a family.
        for (const id of toolIds) {
          const command = scene.layout.leafMeta?.[id]?.params?.command;
          if (typeof command === "string") restoreTerminal(id, { cwd: CWD, shell: "/bin/fake", command });
        }
        setReady(true);
      }, (error: unknown) => console.error(error));
    } else setReady(true);
    return () => {
      cancelled = true;
      stopTodos();
      detach?.();
      if (scene.viewers) disposeDemoSessions(fake, toolIds);
      disposeOwn();
    };
  }, [scene]);

  // The cursor's tour: right-click each header in turn, holding on each
  // context, while the window is on screen. Reduced motion opens the first
  // one and stays.
  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    const tour = scene.contextTour;
    if (!ready || !root || !cursor || !tour?.length) return;
    let controller: AbortController | null = null;
    const stop = () => {
      controller?.abort(new DemoStopped());
      controller = null;
    };
    const play = () => {
      if (controller) return;
      const run = new AbortController();
      controller = run;
      tourContexts(root, cursor, tour, run.signal).catch((error: unknown) => {
        if (!(error instanceof DemoStopped)) console.error(error);
      });
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio >= 0.35) play();
      else if (!entry.isIntersecting) stop();
    }, { threshold: [0, 0.35] });
    observer.observe(root);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [ready, scene]);

  // A playable scene's window is not inert, so its pages take clicks. Everything
  // off the path from the window to each frame is made inert instead, again as
  // the Wall renders, and only the frames take the pointer.
  useEffect(() => {
    const root = rootRef.current;
    const win = root?.closest<HTMLElement>("[data-demo-window]");
    if (!ready || !root || !win || !scene.playable) return;
    const inerted = new WeakSet<Element>();
    const isolate = () => {
      const path = new Set<Element>([root]);
      for (let node: Element | null = root; node && node !== win; node = node.parentElement) path.add(node);
      for (const frame of root.querySelectorAll("iframe")) {
        for (let node: Element | null = frame; node && node !== root; node = node.parentElement) path.add(node);
      }
      for (const node of path) {
        if (inerted.has(node)) node.removeAttribute("inert");
        for (const sibling of node === root ? root.children : node.parentElement?.children ?? []) {
          if (path.has(sibling) || sibling.hasAttribute("inert")) continue;
          sibling.setAttribute("inert", "");
          inerted.add(sibling);
        }
      }
    };
    isolate();
    const observer = new MutationObserver(isolate);
    observer.observe(win, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ready, scene]);

  if (!ready) return null;
  return (
    <div
      ref={rootRef}
      className={`relative flex h-full min-h-0 w-full ${scene.playable ? "pointer-events-none [&_iframe]:pointer-events-auto" : ""}`}
      style={APP_TYPE_SCALE}
    >
      {/* Shown but inactive, as an outgoing Workspace is while it fades: its
          terminals stay attached, and it takes no window input. */}
      <WorkspaceVisibleContext.Provider value={true}>
        <Wall
          workspaceId={scene.workspaceId}
          restoredLathLayout={scene.layout}
          initialDoors={scene.doors}
          initialMode="passthrough"
          active={false}
          baseboardHint={baseboard !== "main"}
          baseboardControls={baseboard !== "sidebar"}
        />
      </WorkspaceVisibleContext.Provider>
      {scene.contextTour ? <Cursor ref={cursorRef} /> : null}
    </div>
  );
}

/** Where in `root` the cursor's tip goes to right-click `header`: a little way
 *  in from its left end. */
export function headerPoint(root: HTMLElement, header: HTMLElement): { x: number; y: number } {
  const at = offsetWithin(header, root);
  return { x: at.x + Math.min(90, header.offsetWidth / 3), y: at.y + header.offsetHeight / 2 };
}

/** A right-click where the cursor's tip is, as the reader's own would arrive,
 *  the cursor showing the press. */
export function rightClick(header: HTMLElement, cursor: HTMLElement): void {
  cursor.dataset.pressed = "true";
  setTimeout(() => { cursor.dataset.pressed = "false"; }, 140);
  const tip = cursor.getBoundingClientRect();
  header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: tip.left, clientY: tip.top }));
}

async function tourContexts(root: HTMLElement, cursor: HTMLElement, tour: readonly string[], signal: AbortSignal): Promise<void> {
  const finger = new Finger(root, cursor, signal);
  const header = async (id: string) => {
    for (;;) {
      const found = root.querySelector<HTMLElement>(`[data-pane-header-for="${id}"]`);
      if (found) return found;
      await finger.sleep(50);
    }
  };
  if (prefersReducedMotion()) {
    const first = await header(tour[0]);
    await finger.moveTo(headerPoint(root, first), 0);
    rightClick(first, cursor);
    return;
  }
  finger.show(true);
  for (;;) {
    for (const id of tour) {
      const target = await header(id);
      await finger.moveTo(headerPoint(root, target), 700);
      await finger.sleep(150);
      rightClick(target, cursor);
      await finger.sleep(3_200);
    }
  }
}

/** A pointer arrow, its tip at its position. */
export function Cursor({ ref }: { ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} className="group pointer-events-none absolute left-0 top-0 z-50 opacity-0 transition-opacity duration-150">
      {/* The button: a ring that closes on the tip as it goes down, stays
          filled while held, and opens out and fades as it comes up. */}
      <span
        className={[
          "absolute -left-[11.5px] -top-[11.5px] h-[26px] w-[26px] rounded-full border-2 border-[#b47624] bg-[#b47624]/0",
          "shadow-[0_0_0_1px_rgba(0,0,0,0.35)] opacity-0 scale-[1.9] transition-[opacity,scale,background-color] duration-[420ms] ease-out",
          "group-data-[pressed=true]:scale-100 group-data-[pressed=true]:bg-[#b47624]/35 group-data-[pressed=true]:opacity-100 group-data-[pressed=true]:duration-[120ms]",
        ].join(" ")}
      />
      <svg width="20" height="28" viewBox="0 0 20 28" className="relative origin-top-left drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)] transition-[scale] duration-100 group-data-[pressed=true]:scale-[0.88]">
        <path d="M1.5 1.5v20.5l5.2-5 3.6 8.4 3.3-1.4-3.6-8.3h7.2z" fill="#000" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
