import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { DemoStopped, Finger, offsetWithin } from "../pocket-demo/finger";
import VsCodeDemoWall, { Cursor, headerPoint, rightClick } from "../vscode-demo/VsCodeDemoWall";
import { PORTS_ID } from "../vscode-demo/scenes";

/** The context's port destinations, by the labels the product gives them. */
const OPEN_IN = '[data-terminal-context] button[aria-label="Open in…"]';
const IN_DORMOUSE = '[data-terminal-context] button[aria-label="Open in iframe embed"]';

/**
 * The ports demo's Wall: one terminal running a dev server. While it is on
 * screen a cursor right-clicks its header, and the terminal context lists the
 * port the pane's process tree opened; the cursor shows where it can go, opens
 * it in a browser inside Dormouse, which splits in beside the terminal, then
 * closes that browser and goes again. A press or focus inside the window (to
 * play the video) ends the tour where it is. Reduced motion opens the
 * context on the port's destinations and leaves it.
 */
export default function PortsWall() {
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    if (!root || !cursor) return;
    let controller: AbortController | null = null;
    let done = false;
    const stop = () => {
      controller?.abort(new DemoStopped());
      controller = null;
    };
    const play = () => {
      if (controller || done) return;
      const run = new AbortController();
      controller = run;
      tour(root, cursor, run.signal).catch((error: unknown) => {
        if (!(error instanceof DemoStopped)) console.error(error);
      });
    };
    // The reader's own press, or focus going into the page's frame, is theirs.
    const takeOver = () => {
      done = true;
      stop();
      cursor.style.opacity = "0";
    };
    const onBlur = () => {
      if (document.activeElement instanceof HTMLIFrameElement && root.contains(document.activeElement)) takeOver();
    };
    root.addEventListener("pointerdown", takeOver, { capture: true });
    window.addEventListener("blur", onBlur);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio >= 0.35) play();
      else if (!entry.isIntersecting && !prefersReducedMotion()) stop();
    }, { threshold: [0, 0.35] });
    observer.observe(root);
    return () => {
      observer.disconnect();
      root.removeEventListener("pointerdown", takeOver, { capture: true });
      window.removeEventListener("blur", onBlur);
      stop();
    };
  }, []);

  return (
    <div ref={rootRef} data-demo-scene="ports" className="relative flex min-h-0 min-w-0 flex-1">
      <VsCodeDemoWall scene="ports" />
      <Cursor ref={cursorRef} />
    </div>
  );
}

async function tour(root: HTMLElement, cursor: HTMLElement, signal: AbortSignal): Promise<void> {
  const finger = new Finger(root, cursor, signal);
  const find = async <T,>(get: () => T | null | undefined): Promise<T> => {
    for (;;) {
      const found = get();
      if (found) return found;
      await finger.sleep(50);
    }
  };
  // Once its dev server runs, which its header names.
  const header = () => find(() => {
    const found = root.querySelector<HTMLElement>(`[data-pane-header-for="${PORTS_ID}"]`);
    return found?.textContent?.includes("pnpm dev") ? found : null;
  });
  const center = (element: HTMLElement) => {
    const at = offsetWithin(element, root);
    return { x: at.x + element.offsetWidth / 2, y: at.y + element.offsetHeight / 2 };
  };
  const click = async (element: HTMLElement, ms: number) => {
    await finger.moveTo(center(element), ms);
    await finger.sleep(120);
    finger.hold(true);
    await finger.sleep(110);
    finger.hold(false);
    element.click();
  };

  if (prefersReducedMotion()) {
    const first = await header();
    await finger.moveTo(headerPoint(root, first), 0);
    rightClick(first, cursor);
    (await find(() => root.querySelector<HTMLElement>(OPEN_IN))).click();
    return;
  }
  finger.show(true);
  for (;;) {
    // The context: the port the dev server opened.
    const target = await header();
    await finger.moveTo(headerPoint(root, target), 650);
    await finger.sleep(150);
    rightClick(target, cursor);
    await finger.sleep(1_100);

    // Where it can go, and into a browser inside Dormouse, beside the terminal.
    await click(await find(() => root.querySelector<HTMLElement>(OPEN_IN)), 550);
    await finger.sleep(1_500);
    await click(await find(() => root.querySelector<HTMLElement>(IN_DORMOUSE)), 450);
    const browser = await find(() => [...root.querySelectorAll<HTMLElement>("[data-pane-header-for]")]
      .find((h) => h.getAttribute("data-pane-header-for") !== PORTS_ID));
    await finger.moveTo({ x: root.clientWidth * 0.3, y: root.clientHeight * 0.75 }, 700);
    await finger.sleep(4_200);

    // Close it, and again.
    const id = browser.getAttribute("data-pane-header-for");
    const close = await find(() => root.querySelector<HTMLElement>(`[data-pane-header-for="${id}"] button[aria-label="Kill"], [data-pane-header-for="${id}"] button[aria-label="Close"]`));
    await click(close, 650);
    await finger.sleep(900);
  }
}
