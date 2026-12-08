import { useEffect, useRef, useState } from "react";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { ToolImproveModal } from "dormouse-lib/components/wall/ToolImproveModal";
import { toolImproveFacts } from "dormouse-lib/components/wall/tool-improve-prompt";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { DemoStopped, Finger, offsetWithin } from "../pocket-demo/finger";
import { Cursor, headerPoint, rightClick } from "../vscode-demo/VsCodeDemoWall";
import { SCENES, TOOL_PAGE_ID } from "../vscode-demo/scenes";

const FACTS = toolImproveFacts(TOOL_PAGE_ID, SCENES.toolPage.layout.leafMeta?.[TOOL_PAGE_ID]?.params)!;
const noop = () => {};

/**
 * The Dor Tools demo's script, on a loop while it is on screen: the Tool
 * explodes into its page and its terminal and settles, then a cursor
 * right-clicks its header for its terminal context and opens "improve tool".
 * The Wall is inactive, so it renders no modal host: the real modal is drawn
 * here, into `modalBox`, where it takes no keyboard.
 */
export default function DorToolTour({ root, modalBox, setApart }: {
  root: HTMLElement;
  modalBox: HTMLElement;
  setApart(apart: boolean): void;
}) {
  const cursorRef = useRef<HTMLDivElement>(null);
  const [improving, setImproving] = useState(false);

  useEffect(() => {
    const cursor = cursorRef.current;
    if (!cursor || prefersReducedMotion()) return;
    let controller: AbortController | null = null;
    const stop = () => {
      controller?.abort(new DemoStopped());
      controller = null;
      settle(root);
      setImproving(false);
      setApart(false);
    };
    const play = () => {
      if (controller) return;
      const run = new AbortController();
      controller = run;
      tour(root, cursor, run.signal, setApart, setImproving).catch((error: unknown) => {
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
  }, [root, setApart]);

  return (
    <>
      <Cursor ref={cursorRef} />
      {improving ? (
        <ModalContainerContext.Provider value={modalBox}>
          <ToolImproveModal facts={FACTS} home="/Users/you" onCopy={noop} onOpenTerminal={noop} onClose={() => setImproving(false)} />
        </ModalContainerContext.Provider>
      ) : null}
    </>
  );
}

const find = async (finger: Finger, scope: () => ParentNode, selector: string): Promise<HTMLElement> => {
  for (;;) {
    const found = scope().querySelector<HTMLElement>(selector);
    if (found) return found;
    await finger.sleep(50);
  }
};

/** Closes a terminal context a stopped tour left open. */
function settle(root: HTMLElement): void {
  root.querySelector<HTMLElement>('button[aria-label="Close terminal context"]')?.click();
}

async function tour(
  root: HTMLElement,
  cursor: HTMLElement,
  signal: AbortSignal,
  setApart: (apart: boolean) => void,
  setImproving: (improving: boolean) => void,
): Promise<void> {
  const finger = new Finger(root, cursor, signal);
  const center = (element: HTMLElement) => {
    const at = offsetWithin(element, root);
    return { x: at.x + element.offsetWidth / 2, y: at.y + element.offsetHeight / 2 };
  };
  const click = async (element: HTMLElement) => {
    await finger.moveTo(center(element), 600);
    await finger.sleep(180);
    element.click();
  };
  for (;;) {
    await finger.sleep(1_400);
    setApart(true);
    await finger.sleep(4_600);
    setApart(false);
    await finger.sleep(1_400);

    const header = await find(finger, () => root, `[data-pane-header-for="${TOOL_PAGE_ID}"]`);
    finger.show(true);
    await finger.moveTo(headerPoint(root, header), 800);
    await finger.sleep(180);
    rightClick(header, cursor);
    await finger.sleep(2_400);

    await click(await find(finger, () => root, 'button[aria-label="Improve this Tool"]'));
    setImproving(true);
    const dialog = await find(finger, () => root, '[aria-labelledby="tool-improve-title"]');
    await finger.sleep(4_200);

    await click(await find(finger, () => dialog, 'button[aria-label="Close"]'));
    setImproving(false);
    await finger.sleep(400);
    finger.show(false);
  }
}
