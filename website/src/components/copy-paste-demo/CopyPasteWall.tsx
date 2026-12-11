import { useEffect, useRef, useState } from "react";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { terminalLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { Wall } from "dormouse-lib/components/Wall";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { flashCopy, setOverride, setSelection } from "dormouse-lib/lib/mouse-selection";
import { initPlatform } from "dormouse-lib/lib/platform";
import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { initAlertStateReceiver } from "dormouse-lib/lib/terminal-registry";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import "dormouse-lib/wall.css";
import { APP_TYPE_SCALE, disposeDemoSessions, paintDemoTheme } from "../homepage-demos";
import { Cursor } from "../demo-cursor";
import { useDemoTour } from "../demo-tour";
import { offsetWithin, type Finger, type Point } from "../pocket-demo/finger";
import { ran } from "../vscode-demo/scenes";
import { COMMITS, FIRST_COMMIT_ROW, gitLogTui, HASH_COLUMN } from "./git-log-tui";

/** Its own surface id: the homepage's demos share the registry. */
const ID = "surface:11";
// First frame of each expression in the original 60 fps copy-paste film.
const EXPRESSIONS = [
  [0, "🙂"], [101, "😐"], [172, "😠"], [236, "🤬"], [307, "😠"], [325, "😕"],
  [357, "🤔"], [454, "🧐"], [606, "😲"], [906, "😮‍💨"], [1025, "😏"], [1124, "😌"], [1250, "🙂"],
] as const;
const FRAME_MS = 1000 / 60;
const LOOP_FRAMES = 1383;
const TARGET_COMMIT = 3;
const COMMAND = "lazygit";

/**
 * The copy-paste demo's Wall: the real one, on the fake PTY, its one terminal
 * running a git log TUI that has grabbed the mouse. While it is on screen a
 * cursor drags across a commit hash to copy it, and the program
 * takes each drag as a click on its row, so nothing selects; a face in the
 * terminal sours with every try. The cursor points at the header's mouse
 * override, clicks it, and drags the same hash again, which now selects and
 * opens the copy editor; the copy is confirmed.
 * Every step is the product's own handling of the events the cursor sends;
 * the editor opens in the demo's own box (`ModalContainerContext`).
 */
export default function CopyPasteWall() {
  useRestoredTheme(undefined, paintDemoTheme);
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const faceRef = useRef<HTMLSpanElement>(null);
  const tuiRef = useRef<ReturnType<typeof gitLogTui> | null>(null);
  const [ready, setReady] = useState(false);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const fake = initPlatform("fake") as FakePtyAdapter;
    const dispose = () => disposeDemoSessions(fake, [ID]);
    dispose();
    initAlertStateReceiver();
    fake.setScenario(ID, { name: COMMAND, chunks: [{ delay: 0, data: ran(COMMAND) }] });
    const tui = gitLogTui((data) => fake.sendOutput(ID, data, { skipActivity: true }));
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const stopSpawn = fake.onPtySpawn(({ id }) => {
      if (id !== ID) return;
      fake.setInputHandler(ID, (data) => tui.input(data));
      // After the scenario's prompt, which plays on the next tick.
      clearTimeout(startTimer);
      startTimer = setTimeout(() => {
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
      clearTimeout(startTimer);
      tuiRef.current = null;
      dispose();
    };
  }, []);

  useDemoTour(
    rootRef,
    cursorRef,
    (finger) => demonstrate(rootRef.current!, faceRef.current!, initPlatform("fake") as FakePtyAdapter, () => tuiRef.current, finger),
    { threshold: 0.4, enabled: ready },
  );

  if (!ready) return null;
  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 w-full" style={APP_TYPE_SCALE}>
      <WorkspaceVisibleContext.Provider value={true}>
        <ModalContainerContext.Provider value={frame}>
          <Wall
            workspaceId="homepage-demo-copy-paste"
            restoredLathLayout={{ version: 1, tree: { root: { kind: "leaf", id: ID } }, leafMeta: { [ID]: terminalLeafMeta(COMMAND) } }}
            initialMode="passthrough"
            active={false}
          />
        </ModalContainerContext.Provider>
      </WorkspaceVisibleContext.Provider>
      {/* Its transform holds the copy editor's fixed box to the Wall. */}
      <div ref={setFrame} className="pointer-events-none absolute inset-0 z-40" style={{ transform: "translateZ(0)" }} />
      {/* Beside the hash, clear of the cursor and its selection. */}
      <span
        ref={faceRef}
        aria-hidden
        className="pointer-events-none absolute left-[max(124px,28%)] top-[28%] z-50 -translate-x-1/2 -translate-y-1/2 text-[68px] leading-none drop-shadow-[0_3px_6px_rgba(0,0,0,0.5)]"
        style={{ fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif' }}
      >
        {EXPRESSIONS[0][1]}
      </span>
      <Cursor ref={cursorRef} />
    </div>
  );
}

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

/** Mouse events at the cursor's point, in the client pixels the terminal
 *  reads: its offset from the screen, at the scale the page draws it, as it
 *  stands when the drag starts. */
function mouse(screen: HTMLElement, screenAt: Point) {
  const box = screen.getBoundingClientRect();
  const scale = box.width / screen.offsetWidth || 1;
  return (type: string, at: Point, buttons: number) => {
    screen.dispatchEvent(new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons,
      detail: type === "mousedown" || type === "mouseup" ? 1 : 0,
      clientX: box.left + (at.x - screenAt.x) * scale,
      clientY: box.top + (at.y - screenAt.y) * scale,
    }));
  };
}

async function demonstrate(
  root: HTMLElement,
  face: HTMLElement,
  fake: FakePtyAdapter,
  tui: () => ReturnType<typeof gitLogTui> | null,
  finger: Finger,
): Promise<void> {
  const measure = async () => {
    const g = await finger.find(() => grid(root, fake));
    const row = FIRST_COMMIT_ROW + TARGET_COMMIT;
    return {
      cell: g.cell,
      from: g.cell(HASH_COLUMN, row),
      send: mouse(g.screen, g.at),
    };
  };

  for (;;) {
    const start = await measure();
    const epoch = performance.now();
    // A tour stopped mid-drag may leave the button, selection or override set.
    finger.hold(false);
    setSelection(ID, null);
    setOverride(ID, "off");
    tui()?.select(0);

    // Both tracks use the film's frame numbers on the same clock. A late
    // browser paint mustn't add another frame of delay to every later cue.
    const remaining = (frame: number) => Math.max(0, epoch + frame * FRAME_MS - performance.now());
    const until = (frame: number) => finger.sleep(remaining(frame));
    const move = (to: Point, end: number, onFrame?: (at: Point) => void) =>
      finger.moveTo(to, Math.max(1, remaining(end)), onFrame);

    async function expressions() {
      for (const [frame, expression] of EXPRESSIONS) {
        await until(frame);
        face.textContent = expression;
      }
    }

    async function drag(cells: number, timing: { arrive: number; press: number; motion: number; end: number; release: number }) {
      const { cell, from, send } = await measure();
      const to = cell(HASH_COLUMN + cells, FIRST_COMMIT_ROW + TARGET_COMMIT);
      await move(from, timing.arrive);
      await until(timing.press);
      finger.hold(true);
      send("mousedown", from, 1);
      await until(timing.motion);
      await move(to, timing.end, (at) => send("mousemove", at, 1));
      await until(timing.release);
      finger.hold(false);
      send("mouseup", to, 0);
    }

    async function gestures() {
      // A short tug, then two quick full-width retries. The program takes
      // each press as a row click. Drop the Cmd+C offer after each release.
      await finger.moveTo(start.cell(HASH_COLUMN + 0.6, FIRST_COMMIT_ROW + TARGET_COMMIT - 0.3), 1);
      finger.show(true);
      await drag(1, { arrive: 48, press: 61, motion: 65, end: 73, release: 85 });
      setSelection(ID, null);
      await until(92);
      const width = COMMITS[TARGET_COMMIT].hash.length;
      await drag(width, { arrive: 100, press: 114, motion: 118, end: 136, release: 150 });
      setSelection(ID, null);
      await drag(width, { arrive: 180, press: 188, motion: 192, end: 205, release: 222 });
      setSelection(ID, null);

      // The cursor stays parked through the angry, confused and thinking faces.
      await until(392);
      const button = await finger.find(() => root.querySelector<HTMLButtonElement>('button[aria-label="Override mouse capture"]'));
      await move(finger.center(button), 443);
      button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
      await until(585);
      finger.hold(true);
      await until(593);
      button.click();
      finger.hold(false);
      await until(646);
      button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: root }));

      // The selection finishes growing well before the mouse comes up.
      await drag(width, { arrive: 716, press: 726, motion: 732, end: 778, release: 834 });
      await finger.find(() => root.querySelector(`[data-copy-editor-for="${ID}"] [data-copy-state]`));
      await until(961);
      // The film copies from the keyboard. Leave the clipboard to the reader.
      finger.show(false);
      flashCopy(ID, 44 * FRAME_MS);
      await until(1162);
      finger.show(true);
      const { cell, send } = await measure();
      const firstRow = cell(HASH_COLUMN + 4, FIRST_COMMIT_ROW);
      await move(firstRow, 1244);
      await until(1353);
      finger.hold(true);
      send("mousedown", firstRow, 1);
      await until(1360);
      finger.hold(false);
      send("mouseup", firstRow, 0);
      setSelection(ID, null);
      await until(LOOP_FRAMES);
    }

    await Promise.all([expressions(), gestures()]);
  }
}
