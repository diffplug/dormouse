import { useEffect, useRef, useState } from "react";
import { ModalContainerContext } from "dormouse-lib/components/design";
import { ToolImproveModal } from "dormouse-lib/components/wall/ToolImproveModal";
import { toolImproveFacts } from "dormouse-lib/components/wall/tool-improve-prompt";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { DemoStopped, Finger, offsetWithin } from "../pocket-demo/finger";
import VsCodeDemoWall, { Cursor, headerPoint, rightClick } from "../vscode-demo/VsCodeDemoWall";
import { IMAGE_TOOL_ID, SCENES } from "../vscode-demo/scenes";

const FACTS = toolImproveFacts(IMAGE_TOOL_ID, SCENES.imageTool.layout.leafMeta?.[IMAGE_TOOL_ID]?.params)!;
const noop = () => {};

/** The improve modal opens from the context's "improve tool" row at the top
 *  of the pane: it hangs just under the header rather than mid-card, and
 *  drops in from that row as the veil fades up. */
const MODAL_CSS = `
.image-tool-modal > div { align-items: flex-start; padding-top: 44px; animation: image-tool-veil 240ms ease-out both; }
.image-tool-modal [role="dialog"] { transform-origin: 18% 0; animation: image-tool-modal-in 380ms cubic-bezier(0.22, 1, 0.36, 1) both; }
@keyframes image-tool-veil { from { background-color: transparent; } }
@keyframes image-tool-modal-in { from { opacity: 0; transform: translateY(-18px) scale(0.92); } }
@media (prefers-reduced-motion: reduce) {
  .image-tool-modal > div, .image-tool-modal [role="dialog"] { animation: none; }
}
`;

interface Point { x: number; y: number }

/**
 * The Dor Tools demo's Wall: the product's image editor, the built-in file
 * Tool, open on the Dor Tools cartoon. While it is on screen a cursor marks
 * the cartoon up with the editor's own tools, steps back while the demo
 * explodes the Tool into its page and its terminal, right-clicks the Tool's
 * header for its context, and opens "Improve this Tool"; then it undoes its
 * marks and goes again. The Wall is inactive, so it renders no modal host: the real
 * modal is drawn here, where it takes no keyboard.
 */
export default function ImageToolWall({ setApart }: { setApart(apart: boolean): void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const [improving, setImproving] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    if (!root || !cursor || prefersReducedMotion()) return;
    let controller: AbortController | null = null;
    const stop = () => {
      controller?.abort(new DemoStopped());
      controller = null;
      setImproving(false);
      setApart(false);
      root.querySelector<HTMLElement>('button[aria-label="Close terminal context"]')?.click();
    };
    const play = () => {
      if (controller) return;
      const run = new AbortController();
      controller = run;
      tour(root, cursor, run.signal, setImproving, setApart).catch((error: unknown) => {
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
  }, [setApart]);

  return (
    <div ref={rootRef} className="relative flex min-h-0 min-w-0 flex-1">
      <VsCodeDemoWall scene="imageTool" />
      <style>{MODAL_CSS}</style>
      {/* Its transform holds the modal's fixed overlay to the card. */}
      <div ref={modalRef} className="image-tool-modal pointer-events-none absolute inset-0 z-40" style={{ transform: "translateZ(0)" }} />
      {improving && modalRef.current ? (
        <ModalContainerContext.Provider value={modalRef.current}>
          <ToolImproveModal facts={FACTS} home="/Users/you" onCopy={noop} onOpenTerminal={noop} onClose={() => setImproving(false)} />
        </ModalContainerContext.Provider>
      ) : null}
      <Cursor ref={cursorRef} />
    </div>
  );
}

/** The editor's page, once it has drawn its image. */
function editorPage(root: HTMLElement) {
  const frame = root.querySelector("iframe");
  const doc = frame?.contentDocument;
  const canvas = doc?.querySelector<HTMLCanvasElement>(".image-editor canvas");
  if (!frame || !doc || !canvas || !canvas.clientWidth || !/ by \d+ pixels$/.test(canvas.getAttribute("aria-label") ?? "")) return null;
  return { frame, doc, canvas, win: frame.contentWindow as Window & typeof globalThis };
}

async function tour(
  root: HTMLElement,
  cursor: HTMLElement,
  signal: AbortSignal,
  setImproving: (on: boolean) => void,
  setApart: (apart: boolean) => void,
): Promise<void> {
  const finger = new Finger(root, cursor, signal);
  const find = async <T,>(get: () => T | null | undefined): Promise<T> => {
    for (;;) {
      const found = get();
      if (found) return found;
      await finger.sleep(80);
    }
  };
  const centerOf = (element: HTMLElement): Point => {
    const at = offsetWithin(element, root);
    return { x: at.x + element.offsetWidth / 2, y: at.y + element.offsetHeight / 2 };
  };

  for (;;) {
    const page = await find(() => editorPage(root));
    const { frame, doc, canvas, win } = page;
    const frameAt = offsetWithin(frame, root);
    /** A point in the page's viewport as a point in the root. */
    const fromPage = (p: Point): Point => ({ x: frameAt.x + p.x, y: frameAt.y + p.y });
    const pageCenter = (element: Element): Point => {
      const box = element.getBoundingClientRect();
      return fromPage({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    };
    // The image as the editor fits it (`fitView`): whole, centered, inset 8px
    // a side in device pixels, never past 100%.
    const [, iw, ih] = (canvas.getAttribute("aria-label") ?? "").match(/(\d+) by (\d+) pixels$/)!.map(Number);
    const dpr = win.devicePixelRatio || 1;
    const vw = canvas.clientWidth * dpr;
    const vh = canvas.clientHeight * dpr;
    const zoom = Math.min(1, (vw - 16) / iw, (vh - 16) / ih);
    const ox = Math.round((vw - iw * zoom) / 2);
    const oy = Math.round((vh - ih * zoom) / 2);
    const canvasBox = canvas.getBoundingClientRect();
    /** An image pixel, in the page's viewport. */
    const onImage = (x: number, y: number): Point => ({ x: canvasBox.left + (ox + x * zoom) / dpr, y: canvasBox.top + (oy + y * zoom) / dpr });
    const pointer = (type: string, at: Point, buttons: number) => canvas.dispatchEvent(new win.PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
      button: type === "pointermove" ? -1 : 0, buttons, clientX: at.x, clientY: at.y,
    }));
    const click = async (element: HTMLElement, ms = 500) => {
      await finger.moveTo(pageCenter(element), ms);
      await finger.sleep(160);
      finger.hold(true);
      await finger.sleep(110);
      finger.hold(false);
      element.click();
      await finger.sleep(150);
    };
    const tool = (label: string) => find(() => doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`));
    const drag = async (from: Point, to: Point) => {
      await finger.moveTo(fromPage(from), 450);
      await finger.sleep(140);
      finger.hold(true);
      pointer("pointerdown", from, 1);
      await finger.sleep(120);
      const a = fromPage(from);
      await finger.moveTo(fromPage(to), 700, (at) => pointer("pointermove", { x: from.x + at.x - a.x, y: from.y + at.y - a.y }, 1));
      await finger.sleep(80);
      finger.hold(false);
      pointer("pointerup", to, 0);
      await finger.sleep(200);
    };
    const tap = async (at: Point) => {
      await finger.moveTo(fromPage(at), 450);
      await finger.sleep(140);
      finger.hold(true);
      pointer("pointerdown", at, 1);
      await finger.sleep(110);
      finger.hold(false);
      pointer("pointerup", at, 0);
      await finger.sleep(250);
    };

    finger.show(true);
    await finger.sleep(300);

    // Circle the mousetrap's ":q!".
    await click(await tool("Ellipse"));
    await drag(onImage(600, 770), onImage(915, 1150));
    await finger.sleep(250);

    // Number the tablet and the cursor on the table.
    await click(await tool("Numbered callout"));
    await tap(onImage(470, 800));
    await tap(onImage(150, 880));
    await finger.sleep(500);

    // Apart: the page, and the terminal behind it that serves it.
    finger.show(false);
    await finger.sleep(150);
    setApart(true);
    await finger.sleep(3_200);
    setApart(false);
    await finger.sleep(800);
    finger.show(true);

    // The Tool's context, from its header, and "Improve this Tool".
    const header = await find(() => root.querySelector<HTMLElement>(`[data-pane-header-for="${IMAGE_TOOL_ID}"]`));
    await finger.moveTo(headerPoint(root, header), 600);
    await finger.sleep(180);
    rightClick(header, cursor);
    await finger.sleep(1_200);
    const improve = await find(() => root.querySelector<HTMLElement>('button[aria-label="Improve this Tool"]'));
    await finger.moveTo(centerOf(improve), 450);
    await finger.sleep(180);
    improve.click();
    setImproving(true);
    const dialog = await find(() => root.querySelector<HTMLElement>('[aria-labelledby="tool-improve-title"]'));
    await finger.sleep(1_300);
    // Its way to the Tool's source, where an agent can change it.
    const source = await find(() => [...dialog.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes("Open terminal at source")));
    await finger.moveTo(centerOf(source), 550);
    await finger.sleep(1_400);
    const close = await find(() => dialog.querySelector<HTMLElement>('button[aria-label="Close"]'));
    await finger.moveTo(centerOf(close), 450);
    await finger.sleep(180);
    setImproving(false);
    root.querySelector<HTMLElement>('button[aria-label="Close terminal context"]')?.click();
    await finger.sleep(300);

    // Undo the marks, and go again.
    const undo = await tool("Undo");
    await finger.moveTo(pageCenter(undo), 550);
    for (let i = 0; i < 3; i++) {
      await finger.sleep(180);
      undo.click();
    }
    await finger.sleep(400);
    finger.show(false);
    await finger.sleep(600);
  }
}
