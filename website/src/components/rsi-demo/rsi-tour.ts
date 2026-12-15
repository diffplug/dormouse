import { headerPoint } from "../demo-cursor";
import { offsetWithin, type Finger, type Point } from "../pocket-demo/finger";
import { runPlaygroundCli } from "../../lib/playground-fs/cli";
import { PlaygroundControlClient } from "../../lib/playground-fs/control-client";
import type { ChapterId, RsiChapter } from "./chapters";
import type { RsiHost } from "./rsi-host";
import { CWD, FOLDERVIEW_RUN, FOLDERVIEW_TOOL } from "./project";

export interface TourContext {
  root: HTMLElement;
  finger: Finger;
  signal: AbortSignal;
  host: RsiHost;
  chapter: RsiChapter;
}

export const TERMINAL_ID = "surface:1";
const OPEN_IN = '[data-terminal-context] button[aria-label="Open in…"]';
const IN_DORMOUSE = '[data-terminal-context] button[aria-label="Open in iframe embed"]';

/** How long the terminal takes to fold behind the browser. */
export const FOLD_MS = 1500;
/** How long a Tool's iframe takes to swing open off its terminal, or shut. */
export const DOOR_MS = 1100;

/** Types `text` a key at a time, at a typist's uneven pace. */
async function typeOut(ctx: TourContext, id: string, text: string): Promise<void> {
  for (const ch of text) {
    ctx.host.type(id, ch);
    await ctx.finger.sleep(45 + Math.random() * 55);
  }
}

/** Runs the real `dor` CLI against the Wall, as `surface:1` would, and returns its output. */
async function dor(ctx: TourContext, ...args: string[]): Promise<string> {
  const { exitCode, stdout, stderr } = await runPlaygroundCli(args, {
    fs: ctx.host.fs,
    cwd: CWD,
    terminalId: TERMINAL_ID,
    client: new PlaygroundControlClient(TERMINAL_ID),
    terminal: { columns: () => 80, rows: () => 24, write: () => {}, listen: () => () => {} },
  });
  ctx.signal.throwIfAborted();
  if (exitCode !== 0) throw new Error(`dor ${args.join(" ")}: ${stderr || stdout}`);
  return stdout;
}

const createdId = (out: string) => /\bsurface:\d+/.exec(out)?.[0] ?? null;

/** The leaf a Surface's pane is laid out in. */
const leafOf = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-pane-header-for="${id}"]`)?.closest<HTMLElement>(".lath-leaf") ?? null;

/** Every pane's Surface id, left to right as laid out. */
const paneIds = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-pane-header-for]")].map((header) => header.getAttribute("data-pane-header-for")!);

/** The page a pane's iframe shows, once it has drawn `ready`. */
function framePage(root: HTMLElement, id: string, ready: string) {
  const frame = leafOf(root, id)?.querySelector("iframe");
  const doc = frame?.contentDocument;
  if (!frame || !doc?.querySelector(ready)) return null;
  return { frame, doc };
}

/** In development, `?rsi-hold=<chapter>` stops the tour as that chapter
 *  would start, to look at the Wall as the one before it left it. */
const HOLD = import.meta.env.DEV && typeof location !== "undefined" ? new URLSearchParams(location.search).get("rsi-hold") : null;

export async function tour(ctx: TourContext): Promise<void> {
  const { root, finger, host } = ctx;
  const chapter = {
    set: async (id: ChapterId) => {
      if (import.meta.env.DEV) console.log("[rsi] chapter", id, Math.round(performance.now()));
      if (id === HOLD) await new Promise<never>(() => {});
      ctx.chapter.set(id);
    },
  };
  const find = <T,>(get: () => T | null | undefined) => finger.find(get, 80);
  const q = (selector: string) => () => root.querySelector<HTMLElement>(selector);

  await find(() => host.hasShell(TERMINAL_ID) || null);
  await finger.sleep(600);

  // 1. Run a script that serves the folder.
  await chapter.set("run");
  await typeOut(ctx, TERMINAL_ID, FOLDERVIEW_RUN);
  await finger.sleep(350);
  host.type(TERMINAL_ID, "\r");
  await finger.sleep(1400);

  // 2. The terminal knows its port: open it beside it.
  await chapter.set("open");
  const header = await find(q(`[data-pane-header-for="${TERMINAL_ID}"]`));
  finger.show(true);
  await finger.moveTo(headerPoint(root, header), 700);
  await finger.sleep(200);
  await finger.rightClick(header);
  await finger.sleep(1200);
  await finger.tap(await find(q(OPEN_IN)), 550);
  await finger.sleep(900);
  await finger.tap(await find(q(IN_DORMOUSE)), 450);
  const browserId = await find(() => paneIds(root).find((id) => id !== TERMINAL_ID));
  await find(() => framePage(root, browserId, "#tree li"));
  await finger.moveTo({ x: root.clientWidth * 0.72, y: root.clientHeight * 0.55 }, 800);
  await finger.sleep(2600);

  // 3. Fold the terminal back behind the browser: the shape of a Dor Tool.
  await chapter.set("fold");
  finger.show(false);
  await finger.sleep(500);
  const terminalLeaf = (await find(() => leafOf(root, TERMINAL_ID)))!;
  const browserLeaf = (await find(() => leafOf(root, browserId)))!;
  root.setAttribute("data-rsi-folding", "");
  browserLeaf.setAttribute("data-rsi-front", "");
  // Around the middle of the gutter, so it lands square behind the browser.
  const gutter = browserLeaf.offsetLeft - (terminalLeaf.offsetLeft + terminalLeaf.offsetWidth);
  terminalLeaf.style.setProperty("--rsi-hinge", `${terminalLeaf.offsetWidth + gutter / 2}px`);
  terminalLeaf.setAttribute("data-rsi-fold", "");
  await finger.sleep(50);
  terminalLeaf.setAttribute("data-rsi-fold", "folded");
  await finger.sleep(FOLD_MS + 300);

  // The real thing, under cover of the fold: the project's own Tool takes the
  // browser's place, then the terminal goes, and the Tool has the window.
  const toolId = createdId(await dor(ctx, "tool", FOLDERVIEW_TOOL, "--minimize")) ?? "";
  root.setAttribute("data-rsi-hide-doors", "");
  // The browser has focus, which an arrange never minimizes.
  await dor(ctx, "set", TERMINAL_ID, "--focus");
  await dor(ctx, "arrange", `${TERMINAL_ID} 50% | ${toolId} 50%`, "--minimize-others");
  leafOf(root, toolId)?.setAttribute("data-rsi-front", "");
  await find(() => framePage(root, toolId, "#tree li"));
  await dor(ctx, "kill", browserId, "--confirm-dangerously");
  await finger.sleep(900);
  await dor(ctx, "kill", TERMINAL_ID, "--confirm-dangerously");
  root.removeAttribute("data-rsi-folding");
  root.removeAttribute("data-rsi-hide-doors");
  await finger.sleep(2200);

  // 4. A click in the folder previews the file: the Tool's own source.
  await chapter.set("code");
  const folder = (await find(() => framePage(root, toolId, "#tree li")))!;
  await clickRow(ctx, toolId, folder, "folderview.js");
  const previewId = await find(() => paneIds(root).find((id) => id !== toolId));
  await find(() => framePage(root, previewId, ".monaco-editor .view-line"));
  await finger.sleep(3500);

  // 5. Markdown opens as a document, in the same preview pane.
  await chapter.set("markdown");
  await clickRow(ctx, toolId, (await find(() => framePage(root, toolId, "#tree li")))!, "README.md");
  await find(() => framePage(root, previewId, "[contenteditable=true] h1"));
  await finger.sleep(4000);
  finger.show(false);

  // 6. Behind each page, the terminal that serves it.
  await chapter.set("explode");
  const doors = [toolId, previewId].map((id) => leafOf(root, id)).filter((leaf): leaf is HTMLElement => leaf !== null);
  for (const leaf of doors) {
    leaf.querySelector("[data-tool-half=browser]")?.setAttribute("data-rsi-label", "iframe");
    leaf.querySelector("[data-tool-half=terminal]")?.setAttribute("data-rsi-label", "terminal");
  }
  root.setAttribute("data-rsi-open", "");
  for (const leaf of doors) {
    leaf.setAttribute("data-rsi-door", "open");
    await finger.sleep(260);
  }
  await finger.sleep(DOOR_MS + 5200);
  for (const leaf of doors) leaf.setAttribute("data-rsi-door", "closed");
  await finger.sleep(DOOR_MS + 200);
  for (const leaf of doors) leaf.removeAttribute("data-rsi-door");
  root.removeAttribute("data-rsi-open");
  await finger.sleep(1200);
}

/** Moves to the folder page's row named `name` and clicks it. */
async function clickRow(ctx: TourContext, toolId: string, page: { frame: HTMLIFrameElement; doc: Document }, name: string): Promise<void> {
  const { finger, root } = ctx;
  const row = [...page.doc.querySelectorAll<HTMLElement>("li[role=treeitem] > .row")].find((r) => r.querySelector(".name")?.textContent === name);
  if (!row) throw new Error(`no row ${name} in ${toolId}`);
  const at = offsetWithin(page.frame, root);
  const box = row.getBoundingClientRect();
  const point: Point = { x: at.x + box.left + Math.min(70, box.width / 3), y: at.y + box.top + box.height / 2 };
  finger.show(true);
  await finger.moveTo(point, 650);
  await finger.sleep(160);
  finger.hold(true);
  await finger.sleep(100);
  finger.hold(false);
  row.click();
  await finger.sleep(200);
}
