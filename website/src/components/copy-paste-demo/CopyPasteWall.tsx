import { useEffect, useRef, useState } from "react";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { terminalLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { Wall } from "dormouse-lib/components/Wall";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { flashCopy, setOverride, setSelection, TOUCH_COPY_FLASH_MS } from "dormouse-lib/lib/mouse-selection";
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
import { COMMITS, FIRST_COMMIT_ROW, gitLogTui, SUBJECT_COLUMN } from "./git-log-tui";

/** Its own surface id: the homepage's demos share the registry. */
const ID = "surface:11";
/** What the cursor wants to copy, in the second commit's subject. */
const WORDS = "streak count";
const COMMAND = "lazygit";

/**
 * The copy-paste demo's Wall: the real one, on the fake PTY, its one terminal
 * running a git log TUI that has grabbed the mouse. While it is on screen a
 * cursor drags across a few words of a commit to copy them, and the program
 * takes each drag as a click on its row, so nothing selects; a face in the
 * corner sours with every try. The cursor points at the header's mouse
 * override, clicks it, and drags the same words again, which now select and
 * open the copy editor; the copy is confirmed.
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
      {/* How it is going, in a corner the commits' subjects never reach. */}
      <span
        ref={faceRef}
        aria-hidden
        className="pointer-events-none absolute right-5 top-[84px] z-50 text-[76px] leading-none opacity-0 drop-shadow-[0_3px_6px_rgba(0,0,0,0.5)] transition-opacity duration-200"
        style={{ fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif' }}
      />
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
  /** The face in the corner, which crossfades as it changes; none hides it. */
  const mood = (next: string | null) => {
    if (next === null) {
      face.style.opacity = "0";
      return;
    }
    const shown = face.style.opacity === "1";
    face.textContent = next;
    face.style.opacity = "1";
    if (shown) face.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  };
  /** The words to copy and the events that reach them, measured as the drag
   *  starts: a terminal still settling (its font, its fit) moves its cells. */
  const measure = async () => {
    const g = await finger.find(() => grid(root, fake));
    const row = FIRST_COMMIT_ROW + 1;
    const first = SUBJECT_COLUMN + COMMITS[1].subject.indexOf(WORDS);
    // The drag ends a cell past the last letter, which a release mid-cell
    // would leave out.
    return { from: g.cell(first, row), to: g.cell(first + WORDS.length, row), send: mouse(g.screen, g.at) };
  };
  const drag = async (approachMs = 500, dragMs = 650) => {
    const { from, to, send } = await measure();
    await finger.moveTo(from, approachMs);
    await finger.sleep(120);
    finger.hold(true);
    send("mousedown", from, 1);
    await finger.sleep(140);
    await finger.moveTo(to, dragMs, (at) => send("mousemove", at, 1));
    await finger.sleep(110);
    finger.hold(false);
    send("mouseup", to, 0);
  };
  const failedDrag = async (approachMs?: number, dragMs?: number) => {
    await drag(approachMs, dragMs);
    setSelection(ID, null);
  };

  /** No selection, and the mouse back with the program. */
  const reset = () => {
    setSelection(ID, null);
    setOverride(ID, "off");
  };

  finger.show(true);
  for (;;) {
    // As well as at the end: a tour stopped mid-way may have left either.
    reset();
    tui()?.select(5);
    mood("🙂");

    // 1. Drags across a few words, to copy them: the program takes each as a
    //    click on the row and moves its highlight there, and nothing selects.
    //    (Dormouse would offer the program's drag to Cmd+C, §3.8; the demo
    //    drops that offer, as any input to the program does.)
    await failedDrag(650);
    mood("😐");
    await finger.sleep(500);
    await failedDrag();
    mood("😠");
    await finger.sleep(400);
    await failedDrag(400, 450);
    mood("🤬");
    await finger.sleep(1_000);

    // 2. The header's override: its tooltip says what is going on.
    mood("🤔");
    const button = await finger.find(() => root.querySelector<HTMLButtonElement>('button[aria-label="Override mouse capture"]'));
    await finger.moveTo(finger.center(button), 750);
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
    mood("🧐");
    await finger.sleep(1_500);

    // 3. Click it: a temporary override, until the next mouse-up.
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: root }));
    await finger.tap(button, 0);
    mood("😮");
    await finger.sleep(800);

    // 4. The same drag selects now; its release opens the copy editor, and
    //    the copy is confirmed.
    await drag();
    mood("😌");
    const copy = await finger.find(() => root.querySelector<HTMLElement>(`[data-copy-editor-for="${ID}"] [data-copy-state]`));
    await finger.sleep(700);
    await finger.moveTo(finger.center(copy), 550);
    await finger.sleep(150);
    finger.hold(true);
    await finger.sleep(110);
    finger.hold(false);
    // Held as long as touch holds it: at the desktop's 500 ms it is gone
    // before it reads.
    flashCopy(ID, TOUCH_COPY_FLASH_MS);
    mood("😄");
    await finger.sleep(1_500);

    // Start over.
    reset();
    mood(null);
    await finger.moveTo({ x: root.clientWidth * 0.78, y: root.clientHeight * 0.86 }, 700);
    await finger.sleep(500);
  }
}
