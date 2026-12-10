import { useRef } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { Cursor, headerPoint } from "../demo-cursor";
import { useDemoTour } from "../demo-tour";
import type { Finger } from "../pocket-demo/finger";
import VsCodeDemoWall from "../vscode-demo/VsCodeDemoWall";
import { PORTS_ID, SCENES } from "../vscode-demo/scenes";

/** The context's port destinations, by the labels the product gives them. */
const OPEN_IN = '[data-terminal-context] button[aria-label="Open in…"]';
const IN_DORMOUSE = '[data-terminal-context] button[aria-label="Open in iframe embed"]';
const SERVER = SCENES.ports.sessions[PORTS_ID].command;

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
  useDemoTour(rootRef, cursorRef, (finger) => tour(rootRef.current!, finger), { stillPose: true, yieldToReader: true });

  return (
    <div ref={rootRef} data-demo-scene="ports" className="relative flex min-h-0 min-w-0 flex-1">
      <VsCodeDemoWall scene="ports" />
      <Cursor ref={cursorRef} />
    </div>
  );
}

async function tour(root: HTMLElement, finger: Finger): Promise<void> {
  const inRoot = (selector: string) => () => root.querySelector<HTMLElement>(selector);
  // Once its dev server runs, which its header names.
  const header = () => finger.find(() => {
    const found = root.querySelector<HTMLElement>(`[data-pane-header-for="${PORTS_ID}"]`);
    return found?.textContent?.includes(SERVER) ? found : null;
  });

  if (prefersReducedMotion()) {
    const first = await header();
    await finger.moveTo(headerPoint(root, first), 0);
    await finger.rightClick(first);
    (await finger.find(inRoot(OPEN_IN))).click();
    return;
  }
  finger.show(true);
  for (;;) {
    // The context: the port the dev server opened.
    const target = await header();
    await finger.moveTo(headerPoint(root, target), 650);
    await finger.sleep(150);
    await finger.rightClick(target);
    await finger.sleep(960);

    // Where it can go, and into a browser inside Dormouse, beside the terminal.
    await finger.tap(await finger.find(inRoot(OPEN_IN)), 550);
    await finger.sleep(1_500);
    await finger.tap(await finger.find(inRoot(IN_DORMOUSE)), 450);
    const browser = await finger.find(() => [...root.querySelectorAll<HTMLElement>("[data-pane-header-for]")]
      .find((h) => h.getAttribute("data-pane-header-for") !== PORTS_ID));
    await finger.moveTo({ x: root.clientWidth * 0.3, y: root.clientHeight * 0.75 }, 700);
    await finger.sleep(4_200);

    // Close it, and again.
    const id = browser.getAttribute("data-pane-header-for");
    await finger.tap(await finger.find(inRoot(`[data-pane-header-for="${id}"] button[aria-label="Kill"], [data-pane-header-for="${id}"] button[aria-label="Close"]`)), 650);
    await finger.sleep(900);
  }
}
