import { useEffect, useRef, useState } from "react";
import { Wall } from "dormouse-lib/components/Wall";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { initPlatform } from "dormouse-lib/lib/platform";
import { initAlertStateReceiver, restoreTerminal, toggleSessionTodo } from "dormouse-lib/lib/terminal-registry";
import { seedLaunchedCommand, seedTerminalManualCwd } from "dormouse-lib/lib/terminal-state-store";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import "dormouse-lib/wall.css";
import { APP_TYPE_SCALE, disposeDemoSessions, paintDemoTheme } from "../homepage-demos";
import { CWD, ran, SCENES, type SceneName } from "./scenes";

/** Which part of the window-wide Baseboard a Wall draws, as the standalone
 *  window splits it beside a sidebar: the sidebar, at the window's far left,
 *  has the command-mode hint and no controls; main, the reverse. */
export type BaseboardPart = "whole" | "sidebar" | "main";

/**
 * The real Wall inside a homepage demo, on the fake PTY, showing one
 * scene from `./scenes.ts`. The window around it is `inert`, and the Wall is
 * mounted inactive so it never takes the homepage's keyboard or focus.
 */
export default function VsCodeDemoWall({ scene: name, baseboard = "whole" }: { scene: SceneName; baseboard?: BaseboardPart }) {
  useRestoredTheme(undefined, paintDemoTheme);
  const scene = SCENES[name];
  const rootRef = useRef<HTMLDivElement>(null);
  // Set up before the Wall mounts, so its terminals spawn onto their scenarios.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const fake = initPlatform("fake");
    // Its viewers' shells wait for their panes' spawns, so they come first.
    const toolIds = Object.entries(scene.layout.leafMeta ?? {}).filter(([, meta]) => meta.component === "tool").map(([id]) => id);
    const disposeOwn = () => disposeDemoSessions(fake, [...Object.keys(scene.sessions), ...toolIds]);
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
    let cancelled = false;
    let detach: (() => void) | undefined;
    if (scene.viewers) {
      // Loaded only by the scenes that serve files: the other demos never need it.
      void import("../homepage-viewers").then(({ attachViewerTools }) => {
        if (cancelled) return;
        detach = attachViewerTools(fake, toolIds);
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
      disposeOwn();
    };
  }, [scene]);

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
    </div>
  );
}

