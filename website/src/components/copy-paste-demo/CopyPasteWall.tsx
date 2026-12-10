import { useEffect, useRef, useState } from "react";
import { terminalLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { Wall } from "dormouse-lib/components/Wall";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { flashCopy, setOverride, setSelection } from "dormouse-lib/lib/mouse-selection";
import { initPlatform } from "dormouse-lib/lib/platform";
import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { initAlertStateReceiver } from "dormouse-lib/lib/terminal-registry";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import "dormouse-lib/wall.css";
import { APP_TYPE_SCALE, disposeDemoSessions, paintDemoTheme } from "../homepage-demos";
import { DemoStopped, Finger, offsetWithin } from "../pocket-demo/finger";
import { ran } from "../vscode-demo/scenes";
import { Cursor } from "../vscode-demo/VsCodeDemoWall";
import { COMMITS, FIRST_COMMIT_ROW, gitLogTui, SUBJECT_COLUMN } from "./git-log-tui";

/** Its own surface id: the homepage's demos share the registry. */
const ID = "surface:11";
const COMMAND = "lazygit";

/**
 * The copy-paste demo's Wall: the real one, on the fake PTY, its one terminal
 * running a git log TUI that has grabbed the mouse. While it is on screen a
 * cursor clicks in the TUI (the program takes the press and moves its
 * highlight), points at the header's mouse override, clicks it, and drags
 * across a commit, which now selects; the selection is copied.
 * Every step is the product's own handling of the events the cursor sends.
 */
export default function CopyPasteWall() {
  useRestoredTheme(undefined, paintDemoTheme);
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const tuiRef = useRef<ReturnType<typeof gitLogTui> | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const fake = initPlatform("fake") as FakePtyAdapter;
    const dispose = () => disposeDemoSessions(fake, [ID]);
    dispose();
    initAlertStateReceiver();
    fake.setScenario(ID, { name: COMMAND, chunks: [{ delay: 0, data: ran(COMMAND) }] });
    const tui = gitLogTui((data) => fake.sendOutput(ID, data, { skipActivity: true }));
    const stopSpawn = fake.onPtySpawn(({ id }) => {
      if (id !== ID) return;
      fake.setInputHandler(ID, (data) => tui.input(data));
      // After the scenario's prompt, which plays on the next tick.
      setTimeout(() => {
        const { cols, rows } = fake.getPtySize(ID);
        tui.start(cols, rows);
      }, 30);
    });
    const stopResize = fake.onPtyResize(({ id, cols, rows }) => {
      if (id === ID) tui.resize(cols, rows);
    });
    tuiRef.current = tui;
    setReady(true);
    return () => {
      stopSpawn();
      stopResize();
      tuiRef.current = null;
      dispose();
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    if (!ready || !root || !cursor || prefersReducedMotion()) return;
    let controller: AbortController | null = null;
    const stop = () => {
      controller?.abort(new DemoStopped());
      controller = null;
    };
    const play = () => {
      if (controller) return;
      const run = new AbortController();
      controller = run;
      demonstrate(root, cursor, initPlatform("fake") as FakePtyAdapter, () => tuiRef.current, run.signal).catch((error: unknown) => {
        if (!(error instanceof DemoStopped)) console.error(error);
      });
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio >= 0.4) play();
      else if (!entry.isIntersecting) stop();
    }, { threshold: [0, 0.4] });
    observer.observe(root);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [ready]);

  if (!ready) return null;
  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 w-full" style={APP_TYPE_SCALE}>
      <WorkspaceVisibleContext.Provider value={true}>
        <Wall
          workspaceId="homepage-demo-copy-paste"
          restoredLathLayout={{ version: 1, tree: { root: { kind: "leaf", id: ID } }, leafMeta: { [ID]: terminalLeafMeta(COMMAND) } }}
          initialMode="passthrough"
          active={false}
        />
      </WorkspaceVisibleContext.Provider>
      <Cursor ref={cursorRef} />
    </div>
  );
}

interface Point { x: number; y: number }

/** The terminal's grid, in the root's layout pixels (a scale on the window
 *  around it does not change them). */
function grid(root: HTMLElement, fake: FakePtyAdapter) {
  const screen = root.querySelector<HTMLElement>(".xterm-screen");
  if (!screen || !screen.offsetWidth || !fake.hasPty(ID)) return null;
  const { cols, rows } = fake.getPtySize(ID);
  const at = offsetWithin(screen, root);
  const cellWidth = screen.offsetWidth / cols;
  const cellHeight = screen.offsetHeight / rows;
  /** The middle of a cell. */
  const cell = (col: number, row: number): Point => ({ x: at.x + (col + 0.5) * cellWidth, y: at.y + (row + 0.5) * cellHeight });
  return { screen, at, cell };
}

/** Mouse events at the cursor's point, in the coordinates the terminal reads:
 *  its screen's client box less its offset in the root, so that an offset
 *  from that box comes out in layout pixels as the terminal's cells are. */
function mouse(screen: HTMLElement, screenAt: Point) {
  return (type: string, at: Point, buttons: number) => {
    const box = screen.getBoundingClientRect();
    screen.dispatchEvent(new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons,
      detail: type === "mousedown" || type === "mouseup" ? 1 : 0,
      clientX: box.left + at.x - screenAt.x,
      clientY: box.top + at.y - screenAt.y,
    }));
  };
}

async function demonstrate(
  root: HTMLElement,
  cursor: HTMLElement,
  fake: FakePtyAdapter,
  tui: () => ReturnType<typeof gitLogTui> | null,
  signal: AbortSignal,
): Promise<void> {
  const finger = new Finger(root, cursor, signal);
  const find = async <T,>(get: () => T | null | undefined): Promise<T> => {
    for (;;) {
      const found = get();
      if (found) return found;
      await finger.sleep(60);
    }
  };
  const drag = async (from: Point, to: Point, send: ReturnType<typeof mouse>) => {
    await finger.moveTo(from, 650);
    await finger.sleep(160);
    send("mousedown", from, 1);
    await finger.moveTo(to, 900, (at) => send("mousemove", at, 1));
    await finger.sleep(120);
    send("mouseup", to, 0);
  };

  finger.show(true);
  for (;;) {
    const g = await find(() => grid(root, fake));
    const send = mouse(g.screen, g.at);
    const row = (i: number) => FIRST_COMMIT_ROW + i;
    const subjectEnd = (i: number) => SUBJECT_COLUMN + COMMITS[i].subject.length - 1;
    tui()?.select(0);

    // 1. A click on a commit: the program takes it, and moves its highlight.
    const clicked = g.cell(SUBJECT_COLUMN + 4, row(2));
    await finger.moveTo(clicked, 650);
    await finger.sleep(160);
    send("mousedown", clicked, 1);
    await finger.sleep(90);
    send("mouseup", clicked, 0);
    await finger.sleep(1_300);

    // 2. The header's override: its tooltip says what is going on.
    const button = await find(() => root.querySelector<HTMLButtonElement>('button[aria-label="Override mouse capture"]'));
    const at = offsetWithin(button, root);
    await finger.moveTo({ x: at.x + button.offsetWidth / 2, y: at.y + button.offsetHeight / 2 }, 900);
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
    await finger.sleep(2_400);

    // 3. Click it: a temporary override, until the next mouse-up.
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: root }));
    button.click();
    await finger.sleep(1_200);

    // 4. A drag selects now, hash to subject, and is copied.
    await drag(g.cell(2, row(4)), g.cell(subjectEnd(4), row(4)), send);
    await finger.sleep(1_600);
    flashCopy(ID);
    await finger.sleep(1_400);

    // Start over.
    setSelection(ID, null);
    setOverride(ID, "off");
    await finger.moveTo({ x: root.clientWidth * 0.78, y: root.clientHeight * 0.86 }, 800);
    await finger.sleep(900);
  }
}
