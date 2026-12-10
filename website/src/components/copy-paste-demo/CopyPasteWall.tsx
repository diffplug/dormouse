import { useEffect, useRef, useState, type Ref } from "react";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { terminalLeafMeta } from "dormouse-lib/components/wall/lath-wall-engine";
import { Wall } from "dormouse-lib/components/Wall";
import { WorkspaceVisibleContext } from "dormouse-lib/components/wall/wall-context";
import { flashCopy, setOverride, setSelection, TOUCH_COPY_FLASH_MS } from "dormouse-lib/lib/mouse-selection";
import { initPlatform } from "dormouse-lib/lib/platform";
import type { FakePtyAdapter } from "dormouse-lib/lib/platform/fake-adapter";
import { initAlertStateReceiver } from "dormouse-lib/lib/terminal-registry";
import { useRestoredTheme } from "dormouse-lib/lib/themes";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import "dormouse-lib/wall.css";
import { APP_TYPE_SCALE, disposeDemoSessions, paintDemoTheme } from "../homepage-demos";
import { DemoStopped, Finger, offsetWithin } from "../pocket-demo/finger";
import { ran } from "../vscode-demo/scenes";
import { COMMITS, FIRST_COMMIT_ROW, gitLogTui, SUBJECT_COLUMN } from "./git-log-tui";

/** Its own surface id: the homepage's demos share the registry. */
const ID = "surface:11";
const COMMAND = "lazygit";

/**
 * The copy-paste demo's Wall: the real one, on the fake PTY, its one terminal
 * running a git log TUI that has grabbed the mouse. While it is on screen a
 * cursor, a face riding with it, tries to select by clicking in the TUI (the
 * program takes each press and moves its highlight, and the face sours),
 * points at the header's mouse override, clicks it, and drags across a
 * commit, which now selects and opens the copy editor; the copy is confirmed.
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

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    const face = faceRef.current;
    if (!ready || !root || !cursor || !face || prefersReducedMotion()) return;
    let controller: AbortController | null = null;
    const stop = () => {
      controller?.abort(new DemoStopped());
      controller = null;
    };
    const play = () => {
      if (controller) return;
      const run = new AbortController();
      controller = run;
      demonstrate(root, cursor, face, initPlatform("fake") as FakePtyAdapter, () => tuiRef.current, run.signal).catch((error: unknown) => {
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
      <MoodCursor ref={cursorRef} faceRef={faceRef} />
    </div>
  );
}

/** The demo's pointer, with a face beside it that says how the drag is going. */
function MoodCursor({ ref, faceRef }: { ref: Ref<HTMLDivElement>; faceRef: Ref<HTMLSpanElement> }) {
  return (
    <div ref={ref} className="pointer-events-none absolute left-0 top-0 z-50 opacity-0 transition-opacity duration-150">
      <svg width="20" height="28" viewBox="0 0 20 28" className="drop-shadow-[0_1px_2px_rgba(0,0,0,0.5)]">
        <path d="M1.5 1.5v20.5l5.2-5 3.6 8.4 3.3-1.4-3.6-8.3h7.2z" fill="#000" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      <span
        ref={faceRef}
        className="absolute -left-10 -top-8 text-[34px] leading-none opacity-0 drop-shadow-[0_2px_3px_rgba(0,0,0,0.45)] transition-opacity duration-200"
        style={{ fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif' }}
      />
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

/** Mouse events at the cursor's point, in the client pixels the terminal
 *  reads: its offset from the screen, at the scale the page draws it. */
function mouse(screen: HTMLElement, screenAt: Point) {
  return (type: string, at: Point, buttons: number) => {
    const box = screen.getBoundingClientRect();
    const scale = box.width / screen.offsetWidth || 1;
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
  cursor: HTMLElement,
  face: HTMLElement,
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
  /** The face beside the cursor, which pops as it changes; none hides it. */
  const mood = (next: string | null) => {
    if (next === null) {
      face.style.opacity = "0";
      return;
    }
    face.textContent = next;
    face.style.opacity = "1";
    face.animate([{ transform: "scale(0.6)" }, { transform: "scale(1.18)" }, { transform: "scale(1)" }], { duration: 280, easing: "ease-out" });
  };
  const click = async (at: Point, send: ReturnType<typeof mouse>, ms = 500) => {
    await finger.moveTo(at, ms);
    await finger.sleep(120);
    send("mousedown", at, 1);
    await finger.sleep(80);
    send("mouseup", at, 0);
  };
  const center = (element: HTMLElement): Point => {
    const at = offsetWithin(element, root);
    return { x: at.x + element.offsetWidth / 2, y: at.y + element.offsetHeight / 2 };
  };

  finger.show(true);
  for (;;) {
    const g = await find(() => grid(root, fake));
    const send = mouse(g.screen, g.at);
    const row = (i: number) => FIRST_COMMIT_ROW + i;
    const subjectEnd = (i: number) => SUBJECT_COLUMN + COMMITS[i].subject.length - 1;
    tui()?.select(0);
    mood("🙂");

    // 1. Clicks to start a selection: the program takes each one and moves
    //    its highlight, and nothing selects.
    await click(g.cell(SUBJECT_COLUMN + 4, row(2)), send, 650);
    await finger.sleep(450);
    mood("😐");
    await finger.sleep(350);
    await click(g.cell(SUBJECT_COLUMN + 12, row(5)), send);
    await finger.sleep(350);
    mood("😠");
    await click(g.cell(SUBJECT_COLUMN + 2, row(3)), send, 350);
    await finger.sleep(200);
    mood("🤬");
    await finger.sleep(900);

    // 2. The header's override: its tooltip says what is going on.
    mood("🤔");
    const button = await find(() => root.querySelector<HTMLButtonElement>('button[aria-label="Override mouse capture"]'));
    await finger.moveTo(center(button), 750);
    button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: null }));
    mood("🧐");
    await finger.sleep(1_500);

    // 3. Click it: a temporary override, until the next mouse-up.
    button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: root }));
    button.click();
    mood("😮");
    await finger.sleep(800);

    // 4. A drag selects now, hash to subject; its release opens the copy
    //    editor, and the copy is confirmed.
    const from = g.cell(2, row(1));
    const to = g.cell(subjectEnd(1) + 1, row(1));
    await finger.moveTo(from, 550);
    await finger.sleep(120);
    send("mousedown", from, 1);
    await finger.moveTo(to, 800, (at) => send("mousemove", at, 1));
    await finger.sleep(100);
    send("mouseup", to, 0);
    mood("😌");
    const copy = await find(() => root.querySelector<HTMLElement>(`[data-copy-editor-for="${ID}"] [data-copy-state]`));
    await finger.sleep(700);
    await finger.moveTo(center(copy), 550);
    await finger.sleep(150);
    // Held as long as touch holds it: at the desktop's 500 ms it is gone
    // before it reads.
    flashCopy(ID, TOUCH_COPY_FLASH_MS);
    mood("😄");
    await finger.sleep(1_500);

    // Start over.
    setSelection(ID, null);
    setOverride(ID, "off");
    mood(null);
    await finger.moveTo({ x: root.clientWidth * 0.78, y: root.clientHeight * 0.86 }, 700);
    await finger.sleep(500);
  }
}
