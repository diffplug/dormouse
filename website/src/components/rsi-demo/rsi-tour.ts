import { headerPoint } from "../demo-cursor";
import { easeInOut, offsetWithin, type Point } from "../pocket-demo/finger";
import { runPlaygroundCli } from "../../lib/playground-fs/cli";
import { PlaygroundControlClient } from "../../lib/playground-fs/control-client";
import { cfg } from "dormouse-lib/cfg";
import { toolImproveFacts, toolImprovePrompt, type ToolImproveFacts } from "dormouse-lib/components/wall/tool-improve-prompt";
import { CHAPTERS, TOUR_LENGTH, type ChapterId } from "./chapters";
import { agent } from "./rsi-agent";
import { AGENT_EDIT, FOLDERVIEW_JS_V2, workSummary } from "./folderview-versions";
import type { RsiHost } from "./rsi-host";
import { CWD, FOLDERVIEW_JS, FOLDERVIEW_RUN, FOLDERVIEW_TOOL } from "./project";
import { between, lerp } from "./scroll";

/**
 * The /rsi demo's tour, as beats laid end to end down the page's scroll. A
 * beat either scrubs (a glide, a fold, typing: a pure function of how far
 * into it the reader has scrolled, so it runs backward too) or acts (a click,
 * a command: done once, as the reader scrolls onto it, and waited on before
 * the next). Scrolling back over an act starts the Wall over and replays to
 * where the reader is.
 */

/** What the reader asks the agent for. */
const WISH = "show each file's line count, and what changed since main";

export const TERMINAL_ID = "surface:1";
const OPEN_IN = '[data-terminal-context] button[aria-label="Open in…"]';
const IN_DORMOUSE = '[data-terminal-context] button[aria-label="Open in iframe embed"]';
const IMPROVE = 'button[aria-label="Improve this Tool"]';
const MODAL = '[aria-labelledby="tool-improve-title"]';

/** One tour's world, and what its beats learn as they go. */
interface TourState {
  root: HTMLElement;
  cursor: HTMLElement;
  host: RsiHost;
  signal: AbortSignal;
  /** Shows the Wall's improve modal for these facts, or closes it: an
   *  inactive Wall renders none of its own. */
  improve(facts: ToolImproveFacts | null): void;
  ids: { browser?: string; tool?: string; preview?: string; agent?: string };
  facts?: ToolImproveFacts;
  /** Where the cursor is. */
  at: Point;
  /** Where each glide goes from and to, fixed once it has both. */
  glides: Map<Beat, { from: Point; to: Point | null }>;
  /** How much of each typing beat is typed. */
  typed: Map<Beat, number>;
}

interface Beat {
  chapter: ChapterId;
  /** Its share of its chapter's length down the page. */
  weight: number;
  act?(s: TourState): Promise<void> | void;
  /** Called with how far through the beat the reader is, 0 to 1. */
  scrub?(s: TourState, t: number): void;
}

/** Polls `get` until it gives something, while the tour lasts: what a beat
 *  waits on is a page drawn in a frame, which sends no event, never a time. */
async function find<T>(s: TourState, get: () => T | null | undefined): Promise<T> {
  for (;;) {
    s.signal.throwIfAborted();
    const found = get();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

const q = (s: TourState, selector: string) => s.root.querySelector<HTMLElement>(selector);

/** Runs the real `dor` CLI against the Wall, as a command in terminal `caller`
 *  would, and returns its output. */
async function dorAs(s: TourState, caller: string, ...args: string[]): Promise<string> {
  const { exitCode, stdout, stderr } = await runPlaygroundCli(args, {
    fs: s.host.fs,
    cwd: CWD,
    terminalId: caller,
    client: new PlaygroundControlClient(caller),
    terminal: { columns: () => 80, rows: () => 24, write: () => {}, listen: () => () => {} },
  });
  s.signal.throwIfAborted();
  if (exitCode !== 0) throw new Error(`dor ${args.join(" ")}: ${stderr || stdout}`);
  return stdout;
}

const createdId = (out: string) => /\bsurface:\d+/.exec(out)?.[0] ?? null;

const headerOf = (s: TourState, id: string | undefined) => q(s, `[data-pane-header-for="${id}"]`);

/** The leaf a Surface's pane is laid out in. */
const leafOf = (s: TourState, id: string | undefined) => headerOf(s, id)?.closest<HTMLElement>(".lath-leaf") ?? null;

/** A pane that showed up beside `known`. A killed pane's header lingers while
 *  it fades, so wait for those to go before asking. */
const newPane = (s: TourState, known: (string | undefined)[]) =>
  [...s.root.querySelectorAll<HTMLElement>("[data-pane-header-for]")]
    .map((header) => header.getAttribute("data-pane-header-for")!)
    .find((id) => !known.includes(id));

/** The page a pane's iframe shows, once it has drawn `ready`. */
function framePage(s: TourState, id: string | undefined, ready: string) {
  const frame = leafOf(s, id)?.querySelector("iframe");
  const doc = frame?.contentDocument;
  if (!frame || !doc?.querySelector(ready)) return null;
  return { frame, doc };
}

/** The folder page's row `name` in the Tool. */
function folderRow(s: TourState, name: string) {
  const page = framePage(s, s.ids.tool, "#tree li");
  const row = page && [...page.doc.querySelectorAll<HTMLElement>("li[role=treeitem] > .row")].find((r) => r.querySelector(".name")?.textContent === name);
  return page && row ? { frame: page.frame, row } : null;
}

function rowPoint(s: TourState, name: string): Point | null {
  const found = folderRow(s, name);
  if (!found) return null;
  const at = offsetWithin(found.frame, s.root);
  const box = found.row.getBoundingClientRect();
  return { x: at.x + box.left + Math.min(70, box.width / 3), y: at.y + box.top + box.height / 2 };
}

function center(s: TourState, element: HTMLElement | null): Point | null {
  if (!element) return null;
  const at = offsetWithin(element, s.root);
  return { x: at.x + element.offsetWidth / 2, y: at.y + element.offsetHeight / 2 };
}

function headerAt(s: TourState, id: string | undefined): Point | null {
  const header = headerOf(s, id);
  return header && headerPoint(s.root, header);
}

function modalButton(s: TourState, label: string): HTMLElement | null {
  const buttons = q(s, MODAL)?.querySelectorAll<HTMLElement>("button") ?? [];
  return [...buttons].find((b) => b.textContent?.includes(label)) ?? null;
}

const previewClose = (s: TourState) =>
  headerOf(s, s.ids.preview)?.querySelector<HTMLElement>('button[aria-label="Close"], button[aria-label="Kill"]') ?? null;

function showCursor(s: TourState, shown: boolean): void {
  s.cursor.style.opacity = shown ? "1" : "0";
}

let pressing: ReturnType<typeof setTimeout> | undefined;

/** The cursor's press, drawn as it clicks: a click's feedback, the one thing
 *  in the tour that plays out in time. */
function press(s: TourState): void {
  clearTimeout(pressing);
  s.cursor.dataset.pressed = "true";
  pressing = setTimeout(() => { s.cursor.dataset.pressed = "false"; }, 140);
}

/** Moves the cursor to what `to` points at, from where it was when the
 *  reader first scrolled onto this beat. */
function glide(chapter: ChapterId, to: (s: TourState) => Point | null, weight = 0.6): Beat {
  const beat: Beat = {
    chapter,
    weight,
    scrub: (s, t) => {
      const route = s.glides.get(beat) ?? { from: s.at, to: null };
      // Where it goes stays put for the glide: find it once.
      route.to ??= to(s);
      s.glides.set(beat, route);
      const { from } = route;
      const target = route.to ?? from;
      const k = easeInOut(t);
      s.at = { x: lerp(from.x, target.x, k), y: lerp(from.y, target.y, k) };
      s.cursor.style.translate = `${s.at.x}px ${s.at.y}px`;
      showCursor(s, true);
    },
  };
  return beat;
}

/** Types `text` into terminal `id` as far as the reader has scrolled, and
 *  takes it back a key at a time as they scroll up. */
function typing(chapter: ChapterId, id: (s: TourState) => string | undefined, text: string, weight: number): Beat {
  const beat: Beat = {
    chapter,
    weight,
    scrub: (s, t) => {
      const target = id(s);
      if (!target) return;
      showCursor(s, false);
      const want = Math.round(between(t, 0, 0.9) * text.length);
      let have = s.typed.get(beat) ?? 0;
      for (; have < want; have++) s.host.type(target, text[have]);
      for (; have > want; have--) s.host.type(target, "\x7f");
      s.typed.set(beat, have);
    },
  };
  return beat;
}

const act = (chapter: ChapterId, weight: number, run: (s: TourState) => Promise<void> | void): Beat => ({ chapter, weight, act: run });

/** Sends `data` to terminal `id`, as the reader's keys would. */
const keys = (chapter: ChapterId, id: (s: TourState) => string | undefined, data: (s: TourState) => string): Beat =>
  act(chapter, 0.5, (s) => s.host.type(id(s)!, data(s)));

/** Glides to `target` and clicks it, then waits on `then`. */
const clickOn = (chapter: ChapterId, target: (s: TourState) => HTMLElement | null, weight: number, then?: (s: TourState) => Promise<unknown>): Beat[] => [
  glide(chapter, (s) => center(s, target(s)), 0.4),
  act(chapter, weight, async (s) => {
    press(s);
    target(s)?.click();
    await then?.(s);
  }),
];

/** Glides to pane `id`'s header and right-clicks it, as the reader's own would
 *  arrive, then waits for the menu's `ready`. */
const rightClickHeader = (chapter: ChapterId, id: (s: TourState) => string | undefined, ready: string, weight: number): Beat[] => [
  glide(chapter, (s) => headerAt(s, id(s))),
  act(chapter, weight, async (s) => {
    const header = await find(s, () => headerOf(s, id(s)));
    press(s);
    const tip = s.cursor.getBoundingClientRect();
    header.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: tip.left, clientY: tip.top }));
    await find(s, () => q(s, ready));
  }),
];

/** Glides to the folder page's row `name` and clicks it, then waits on `then`. */
const clickRow = (chapter: ChapterId, name: string, weight: number, then?: (s: TourState) => Promise<unknown>): Beat[] => [
  glide(chapter, (s) => rowPoint(s, name)),
  act(chapter, weight, async (s) => {
    press(s);
    folderRow(s, name)?.row.click();
    await then?.(s);
  }),
];

/** The terminal folded back behind the browser, by `t`: the shape of a Dor Tool. */
function fold(s: TourState, t: number): void {
  const terminal = leafOf(s, TERMINAL_ID);
  const browser = leafOf(s, s.ids.browser);
  if (!terminal || !browser) return;
  showCursor(s, false);
  const folding = t > 0;
  if (folding && !terminal.hasAttribute("data-rsi-fold")) {
    // Around the middle of the gutter, so it lands square behind the browser.
    const gutter = browser.offsetLeft - (terminal.offsetLeft + terminal.offsetWidth);
    terminal.style.setProperty("--rsi-hinge", `${terminal.offsetWidth + gutter / 2}px`);
  }
  s.root.toggleAttribute("data-rsi-folding", folding);
  browser.toggleAttribute("data-rsi-front", folding);
  terminal.toggleAttribute("data-rsi-fold", folding);
  terminal.style.setProperty("--rsi-fold", String(easeInOut(t)));
}

/** Each page lifted off the terminal behind it, by `t`, and settled back. */
function doors(s: TourState, t: number): void {
  const open = easeInOut(between(t, 0, 0.3)) * (1 - easeInOut(between(t, 0.8, 1)));
  showCursor(s, false);
  s.root.toggleAttribute("data-rsi-open", open > 0);
  for (const id of [s.ids.tool, s.ids.preview]) {
    const leaf = leafOf(s, id);
    if (!leaf) continue;
    leaf.toggleAttribute("data-rsi-door", open > 0);
    // On the halves that read them, so a frame restyles no more than those.
    for (const half of leaf.querySelectorAll<HTMLElement>("[data-tool-half]")) {
      half.setAttribute("data-rsi-label", half.dataset.toolHalf === "browser" ? "iframe" : "terminal");
      half.style.setProperty("--rsi-door", String(open));
      half.style.setProperty("--rsi-label", String(between(open, 0.6, 1)));
    }
  }
}

/** The agent prints `text`. */
const says = (text: string): Beat => act("agent", 0.7, (s) => s.host.print(s.ids.agent!, text));

const BEATS: Beat[] = [
  // 1. Run a script that serves the folder.
  typing("run", () => TERMINAL_ID, FOLDERVIEW_RUN, 1.6),
  act("run", 1.2, (s) => {
    s.host.type(TERMINAL_ID, "\r");
    return s.host.whenListening(TERMINAL_ID);
  }),

  // 2. The terminal knows its port: open it beside it.
  ...rightClickHeader("open", () => TERMINAL_ID, OPEN_IN, 0.6),
  ...clickOn("open", (s) => q(s, OPEN_IN), 0.5, (s) => find(s, () => q(s, IN_DORMOUSE))),
  ...clickOn("open", (s) => q(s, IN_DORMOUSE), 1.4, async (s) => {
    s.ids.browser = await find(s, () => newPane(s, [TERMINAL_ID]));
    await find(s, () => framePage(s, s.ids.browser, "#tree li"));
  }),

  // 3. Fold the terminal back behind the browser.
  { chapter: "fold", weight: 2.4, scrub: fold },
  // The real thing, under cover of the fold: the project's own Tool takes the
  // browser's place, then the terminal goes, and the Tool has the window.
  act("fold", 1.4, async (s) => {
    const tool = createdId(await dorAs(s, TERMINAL_ID, "tool", FOLDERVIEW_TOOL, "--minimize")) ?? "";
    s.ids.tool = tool;
    s.root.setAttribute("data-rsi-hide-doors", "");
    // The browser has focus, which an arrange never minimizes.
    await dorAs(s, TERMINAL_ID, "set", TERMINAL_ID, "--focus");
    await find(s, () => framePage(s, tool, "#tree li"));
    // The Tool takes the browser's place in one frame, drawn and identical to
    // it: restored with motion, it would grow in from its Door.
    const animate = cfg.layout.animate;
    cfg.layout.animate = false;
    try {
      await dorAs(s, TERMINAL_ID, "arrange", `${TERMINAL_ID} 50% | ${tool} 50%`, "--minimize-others");
      leafOf(s, tool)?.setAttribute("data-rsi-front", "");
      await dorAs(s, TERMINAL_ID, "kill", s.ids.browser!, "--confirm-dangerously");
    } finally {
      cfg.layout.animate = animate;
    }
    await dorAs(s, TERMINAL_ID, "kill", TERMINAL_ID, "--confirm-dangerously");
    await find(s, () => (!headerOf(s, s.ids.browser) && !headerOf(s, TERMINAL_ID)) || null);
    s.root.removeAttribute("data-rsi-folding");
    s.root.removeAttribute("data-rsi-hide-doors");
  }),

  // 4. A click in the folder previews the file: the Tool's own source.
  ...clickRow("code", "folderview.js", 2.4, async (s) => {
    s.ids.preview = await find(s, () => newPane(s, [s.ids.tool]));
    await find(s, () => framePage(s, s.ids.preview, ".monaco-editor .view-line"));
  }),

  // 5. Markdown opens as a document, in the same preview pane.
  ...clickRow("markdown", "README.md", 2.4, (s) => find(s, () => framePage(s, s.ids.preview, "[contenteditable=true] h1"))),

  // 6. Behind each page, the terminal that serves it.
  { chapter: "explode", weight: 1, scrub: doors },

  // 7. Wish it were different: close the preview, and improve the Tool from its context.
  ...clickOn("wish", previewClose, 0.6, (s) => find(s, () => !headerOf(s, s.ids.preview) || null)),
  ...rightClickHeader("wish", (s) => s.ids.tool, IMPROVE, 0.8),
  ...clickOn("wish", (s) => q(s, IMPROVE), 1.2, async (s) => {
    s.facts = toolImproveFacts(s.ids.tool!, {
      surfaceType: "tool", toolName: FOLDERVIEW_TOOL, toolOrigin: { file: `${CWD}/dormouse.yml` },
      toolLaunch: { cwd: CWD }, command: FOLDERVIEW_RUN,
    })!;
    s.improve(s.facts);
    q(s, 'button[aria-label="Close terminal context"]')?.click();
    await find(s, () => q(s, MODAL));
  }),
  ...clickOn("wish", (s) => modalButton(s, "Copy prompt"), 0.6),
  ...clickOn("wish", (s) => modalButton(s, "Open terminal at source"), 0.6, async (s) => {
    s.improve(null);
    s.ids.agent = createdId(await dorAs(s, s.ids.tool!, "split", "--from", s.ids.tool!, "--right"))!;
    await s.host.whenShell(s.ids.agent);
  }),

  // 8. An agent at the Tool's source: paste the prompt, say what you want.
  typing("agent", (s) => s.ids.agent, "claude", 0.6),
  keys("agent", (s) => s.ids.agent, () => "\r"),
  keys("agent", (s) => s.ids.agent, (s) => `\x1b[200~${toolImprovePrompt(s.facts!, "modify")}\x1b[201~`),
  typing("agent", (s) => s.ids.agent, WISH, 1.6),
  keys("agent", (s) => s.ids.agent, () => "\r"),
  // The run: read, edit folderview.js, then restart the Tool in place as
  // `dor skill tools` teaches, with `dor ensure --restart`.
  says(agent.thinking("Reading the Tool")),
  says(agent.tool("Read", "folderview.js") + agent.result(`Read ${FOLDERVIEW_JS.split("\n").length} lines`)),
  says(agent.tool("Bash", "git diff --stat main") + agent.result(workSummary())),
  act("agent", 0.8, (s) => {
    s.host.fs.write(`${CWD}/folderview.js`, FOLDERVIEW_JS_V2);
    s.host.version = 2;
    const removals = `${AGENT_EDIT.del} removal${AGENT_EDIT.del === 1 ? "" : "s"}`;
    s.host.print(s.ids.agent!, agent.tool("Update", "folderview.js")
      + agent.result(`Updated folderview.js with ${AGENT_EDIT.add} additions and ${removals}  ${agent.diff(AGENT_EDIT.add, AGENT_EDIT.del)}`));
  }),
  says(agent.say("A GET /stats route gives each file its line count and its change since main; the page badges each row from it.", "Restarting the Tool so you can see it:")),
  act("agent", 1.2, async (s) => {
    s.host.print(s.ids.agent!, agent.tool("Bash", "dor ensure --restart --cwd ~/acorn -- node folderview.js"));
    const restarted = await dorAs(s, s.ids.agent!, "ensure", "--restart", "--cwd", CWD, "--", ...FOLDERVIEW_RUN.split(" "));
    s.host.print(s.ids.agent!, agent.result(restarted.trim()));
    await find(s, () => framePage(s, s.ids.tool, ".rsi-stat"));
  }),
  says(agent.say("Done. Every row shows its line count; changed files show +/− and M or A, and a folder sums what changed inside it.") + agent.done(14) + agent.prompt()),

  // 9. The Tool, restarted in place, is the one the reader wished for.
  ...clickRow("improved", "src", 1.6),
];

/** Where each beat starts and how long it is, in scroll units: each chapter's
 *  length shared among its beats by their weights. */
const WEIGHTS = new Map<ChapterId, number>();
for (const beat of BEATS) WEIGHTS.set(beat.chapter, (WEIGHTS.get(beat.chapter) ?? 0) + beat.weight);
const SPANS: number[] = [];
const BEAT_STARTS: number[] = [];
for (let i = 0, x = 0; i < BEATS.length; x += SPANS[i++]) {
  const { chapter, weight } = BEATS[i];
  BEAT_STARTS.push(x);
  SPANS.push((weight / WEIGHTS.get(chapter)!) * CHAPTERS.find((c) => c.id === chapter)!.span);
}

/** The beat at `x` scroll units, and how far into it; past the end, one past the last. */
function beatAt(x: number): { index: number; t: number } {
  if (x >= TOUR_LENGTH) return { index: BEATS.length, t: 0 };
  let index = 0;
  while (index + 1 < BEATS.length && BEAT_STARTS[index + 1] <= x) index++;
  return { index, t: Math.max(0, x - BEAT_STARTS[index]) / SPANS[index] };
}

/** How far before an act's start the reader must scroll back before the Wall
 *  starts over, so a trackpad's settling never rewinds it. */
const REWIND_SLACK = 0.3;

/**
 * Keeps one Wall's tour where the reader has scrolled to: enters each beat up
 * to the reader's in turn, waiting on its act, and scrubs every beat it has
 * entered to where the reader is. Scrolled back over an act, it calls
 * `rewind`, which aborts this runner's signal, for a fresh Wall and runner.
 */
export class TourRunner {
  private target = 0;
  /** Beats entered, the act under way among them, if any. */
  private entered = 0;
  private acting = false;
  private readonly scrubbed = new Map<number, number>();

  constructor(
    private readonly s: TourState,
    private readonly rewind: () => void,
    /** Whether the tour is where the reader is, and whether that is its end. */
    private readonly onSettled: (caughtUp: boolean, ended: boolean) => void,
  ) {}

  /** The reader is at `x` scroll units. */
  seek(x: number): void {
    if (this.s.signal.aborted) return;
    this.target = x;
    if (!this.acting) this.run();
    // Back past an act still under way: no need to see it through.
    else if (x < this.lastActStart() - REWIND_SLACK) this.rewind();
  }

  /** Where the newest act entered, or under way, starts. */
  private lastActStart(): number {
    for (let i = this.entered - 1; i >= 0; i--) if (BEATS[i].act) return BEAT_STARTS[i];
    return -Infinity;
  }

  private run(): void {
    let x = this.target;
    const lastAct = this.lastActStart();
    if (x < lastAct - REWIND_SLACK) return this.rewind();
    x = Math.max(x, lastAct);
    const { index, t } = beatAt(x);
    if (this.entered > index || this.entered === BEATS.length) {
      this.settle(index, t);
      this.onSettled(true, index === BEATS.length);
      return;
    }
    this.onSettled(false, false);
    this.settle(this.entered, 0);
    const beat = BEATS[this.entered++];
    this.acting = true;
    void Promise.resolve(beat.act?.(this.s)).then(
      () => {
        this.acting = false;
        this.seek(this.target);
      },
      (error: unknown) => {
        if (!this.s.signal.aborted) console.error(error);
      },
    );
  }

  /** Scrubs every entered beat: those before `index` done, `index` to `t`,
   *  those after it undone. */
  private settle(index: number, t: number): void {
    for (let i = 0; i < this.entered; i++) {
      const want = i < index ? 1 : i === index ? t : 0;
      if (this.scrubbed.get(i) === want) continue;
      this.scrubbed.set(i, want);
      BEATS[i].scrub?.(this.s, want);
    }
  }
}
