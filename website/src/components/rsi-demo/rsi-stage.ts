import { headerPoint } from "../demo-cursor";
import { easeInOut, offsetWithin, type Point } from "../pocket-demo/finger";
import { runPlaygroundCli } from "../../lib/playground-fs/cli";
import { PlaygroundControlClient } from "../../lib/playground-fs/control-client";
import { between, lerp } from "./scroll";
import { CWD } from "./project";
import type { RsiHost } from "./rsi-host";
import { IDS, type Frame, type Target } from "./rsi-tour";

const OPEN_IN = '[data-terminal-context] button[aria-label="Open in…"]';
const IN_DORMOUSE = '[data-terminal-context] button[aria-label="Open in iframe embed"]';
const CONTEXT_CLOSE = 'button[aria-label="Close terminal context"]';
const IMPROVE = 'button[aria-label="Improve this Tool"]';
const MODAL = '[aria-labelledby="tool-improve-title"]';
/** Clears a terminal's screen and scrollback, for a screen written whole. */
const CLEAR = "\x1b[H\x1b[2J\x1b[3J";

/** What each page shows once it is drawn, which the stage waits on before
 *  showing anything. */
const PAGES: [string, string][] = [
  [IDS.browser, "#tree li"],
  [IDS.tool, "#tree li"],
  [IDS.improved, ".rsi-stat"],
  [IDS.code, ".monaco-editor .view-line"],
  [IDS.markdown, "[contenteditable=true] h1"],
];

/**
 * Shows the tour's frames (`./rsi-tour.ts`) on the real Wall: the screens,
 * the fold, the pages lifted off their terminals, the modal and the cursor at
 * once, and what goes through the product (the panes' layout, the terminal
 * context, a folder opened in a page) one step at a time, always toward the
 * newest frame. Every Surface is there from the start, its page loaded; the
 * ones a frame leaves out are minimized, which keeps a page loaded, so any
 * frame is shown without waiting on a page.
 */
export class Stage {
  private frame: Frame | null = null;
  /** What the Wall shows, as far as the stage has taken it. */
  private shown = { terminal: "", agent: "", layout: "", menu: null as Frame["menu"], hinge: false };
  private working = false;
  private focused: string | null = null;
  /** Where each target was last found. */
  private readonly points = new Map<Target, Point>();

  constructor(
    private readonly root: HTMLElement,
    private readonly cursor: HTMLElement,
    private readonly host: RsiHost,
    private readonly improve: (shown: boolean) => void,
    private readonly signal: AbortSignal,
  ) {}

  /** Resolves once every page is drawn. */
  async loaded(): Promise<void> {
    for (const [id, ready] of PAGES) await this.until(() => this.page(id, ready));
  }

  show(frame: Frame): void {
    if (this.signal.aborted) return;
    this.frame = frame;
    this.paint();
    void this.work();
  }

  /** What shows at once: everything but what goes through the product. */
  private paint(): void {
    const f = this.frame!;
    for (const screen of ["terminal", "agent"] as const) {
      if (this.shown[screen] === f[screen]) continue;
      this.shown[screen] = f[screen];
      this.host.print(IDS[screen], CLEAR + f[screen]);
    }
    this.host.listen(IDS.terminal, f.listening);
    this.host.edit(f.edited);
    this.improve(f.improve);
    this.fold(f);
    this.doors(f.doors);
    this.select(f.selected);
    this.point(f);
  }

  /** Takes the Wall one step at a time toward the newest frame. */
  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      for (;;) {
        const f = this.frame!;
        if (this.shown.layout !== f.layout) await this.arrange(f.layout);
        else if (this.shown.menu !== f.menu) await this.menu(f.menu);
        else if (!(await this.openSrc(f.srcOpen))) break;
        this.signal.throwIfAborted();
        // What the step moved, the cursor's targets with it.
        this.paint();
      }
    } catch (error) {
      if (!this.signal.aborted) console.error(error);
    } finally {
      this.working = false;
    }
  }

  private async arrange(layout: string): Promise<void> {
    const ids = layout.match(/surface:\d+/g)!;
    // The focused Surface is never minimized: focus one that stays.
    if (!this.focused || !ids.includes(this.focused)) {
      const paned: string[] = this.shown.layout.match(/surface:\d+/g) ?? [];
      const keep = ids.find((id) => paned.includes(id)) ?? ids[0];
      await this.dor("set", keep, "--focus");
      this.focused = keep;
    }
    const before = this.shown.layout.match(/surface:\d+/g)?.sort().join() ?? "";
    await this.dor("arrange", layout, "--minimize-others");
    this.shown.layout = layout;
    if (ids.sort().join() !== before) {
      // A terminal shown again is fit to its pane a frame later: write its
      // screen again once it is, at that width.
      await new Promise(requestAnimationFrame);
      this.shown.terminal = this.shown.agent = "";
    }
  }

  /** Opens the terminal context the frame shows, closing any other. */
  private async menu(menu: Frame["menu"]): Promise<void> {
    if (this.q(CONTEXT_CLOSE)) {
      this.q(CONTEXT_CLOSE)!.click();
      await this.until(() => !this.q(CONTEXT_CLOSE));
    }
    if (menu) {
      const header = this.header(menu === "tool" ? IDS.tool : IDS.terminal);
      const tip = this.cursor.getBoundingClientRect();
      header?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: tip.left, clientY: tip.top }));
      await this.until(() => this.q(menu === "tool" ? IMPROVE : OPEN_IN));
      if (menu === "openIn") {
        this.q(OPEN_IN)!.click();
        await this.until(() => this.q(IN_DORMOUSE));
      }
    }
    this.shown.menu = menu;
  }

  /** Opens or closes the improved Tool's `src` folder as a click on it does;
   *  false once it is as the frame shows it. */
  private async openSrc(open: boolean): Promise<boolean> {
    const row = this.row(IDS.improved, "src");
    if (!row || (row.parentElement!.getAttribute("aria-expanded") === "true") === open) return false;
    row.click();
    await new Promise(requestAnimationFrame);
    return true;
  }

  /** The terminal folded back behind the page beside it, and once it is
   *  gone behind it, hidden while that page fills the window. */
  private fold({ fold, folded }: Frame): void {
    const terminal = this.leaf(IDS.terminal);
    const front = this.leaf(IDS.browser) ?? this.leaf(IDS.tool);
    const folding = fold > 0 && !!terminal && !!front;
    if (folding && !this.shown.hinge) {
      // Around the middle of the gutter, so it lands square behind the page.
      const gutter = front.offsetLeft - (terminal.offsetLeft + terminal.offsetWidth);
      terminal.style.setProperty("--rsi-hinge", `${terminal.offsetWidth + gutter / 2}px`);
    }
    this.shown.hinge = folding;
    this.root.toggleAttribute("data-rsi-folding", folding);
    for (const leaf of this.root.querySelectorAll("[data-lath-leaf]")) {
      leaf.toggleAttribute("data-rsi-front", folding && leaf === front);
      leaf.toggleAttribute("data-rsi-fold", folding && leaf === terminal);
      leaf.toggleAttribute("data-rsi-folded", folded && leaf === terminal);
    }
    terminal?.style.setProperty("--rsi-fold", String(easeInOut(fold)));
  }

  /** Each page lifted off the terminal behind it, and settled back. */
  private doors(t: number): void {
    const open = easeInOut(between(t, 0, 0.3)) * (1 - easeInOut(between(t, 0.8, 1)));
    this.root.toggleAttribute("data-rsi-open", open > 0);
    for (const id of [IDS.tool, IDS.markdown]) {
      const leaf = this.leaf(id);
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

  /** The row the Tool's page shows selected: as a click selects it, without
   *  the preview a click on a file opens. */
  private select(name: string | null): void {
    const doc = this.page(IDS.tool, "#tree li")?.doc;
    for (const li of doc?.querySelectorAll("li[role=treeitem]") ?? []) {
      const selected = li.querySelector(":scope > .row > .name")?.textContent === name;
      if ((li.getAttribute("aria-selected") === "true") !== selected) li.setAttribute("aria-selected", String(selected));
    }
  }

  private point({ cursor }: Frame): void {
    const from = this.find(cursor.from);
    const to = this.find(cursor.to);
    this.cursor.style.translate = `${lerp(from.x, to.x, cursor.k)}px ${lerp(from.y, to.y, cursor.k)}px`;
    this.cursor.style.opacity = cursor.shown ? "1" : "0";
    this.cursor.dataset.pressed = String(cursor.pressed);
  }

  /** Where `target` is drawn, else where it was last. */
  private find(target: Target): Point {
    const found = this.locate(target);
    if (found) this.points.set(target, found);
    return this.points.get(target) ?? { x: this.root.clientWidth * 0.7, y: this.root.clientHeight * 0.85 };
  }

  private locate(target: Target): Point | null {
    switch (target) {
      case "rest": return null;
      case "terminalHeader": return this.headerAt(IDS.terminal);
      case "toolHeader": return this.headerAt(IDS.tool);
      case "openIn": return this.center(this.q(OPEN_IN));
      case "inDormouse": return this.center(this.q(IN_DORMOUSE));
      case "improve": return this.center(this.q(IMPROVE));
      case "codeRow": return this.rowAt(IDS.tool, "folderview.js");
      case "markdownRow": return this.rowAt(IDS.tool, "README.md");
      case "srcRow": return this.rowAt(IDS.improved, "src");
      case "previewClose": return this.center(this.header(IDS.markdown)?.querySelector<HTMLElement>('button[aria-label="Close"], button[aria-label="Kill"]') ?? null);
      case "copyPrompt": return this.drawnCenter(this.modalButton("Copy prompt"));
      case "openTerminal": return this.drawnCenter(this.modalButton("Open terminal at source"));
    }
  }

  /** Runs the real `dor` CLI against the Wall, as a command in the demo's
   *  terminal would. */
  private async dor(...args: string[]): Promise<void> {
    const { exitCode, stdout, stderr } = await runPlaygroundCli(args, {
      fs: this.host.fs,
      cwd: CWD,
      terminalId: IDS.terminal,
      client: new PlaygroundControlClient(IDS.terminal),
      terminal: { columns: () => 80, rows: () => 24, write: () => {}, listen: () => () => {} },
    });
    this.signal.throwIfAborted();
    if (exitCode !== 0) throw new Error(`dor ${args.join(" ")}: ${stderr || stdout}`);
  }

  /** Polls `get` until it gives something, while the stage lasts: what a
   *  step waits on is drawn in a frame, which sends no event. */
  private async until<T>(get: () => T | null | undefined): Promise<T> {
    for (;;) {
      this.signal.throwIfAborted();
      const found = get();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  private q(selector: string): HTMLElement | null {
    return this.root.querySelector<HTMLElement>(selector);
  }

  private header(id: string): HTMLElement | null {
    return this.leaf(id)?.querySelector<HTMLElement>(`[data-pane-header-for="${id}"]`) ?? null;
  }

  /** The leaf Surface `id` is laid out in, while it is a pane. */
  private leaf(id: string): HTMLElement | null {
    return this.q(`[data-lath-leaf="${id}"]:not([data-lath-parked])`);
  }

  /** The page pane `id` shows, once it has drawn `ready`: minimized too,
   *  where the Wall parks it loaded. */
  private page(id: string, ready: string) {
    const frame = this.root.querySelector<HTMLIFrameElement>(`[data-lath-leaf="${id}"] iframe`);
    const doc = frame?.contentDocument;
    return frame && doc?.querySelector(ready) ? { frame, doc } : null;
  }

  private row(id: string, name: string): HTMLElement | null {
    const doc = this.page(id, "#tree li")?.doc;
    return [...doc?.querySelectorAll<HTMLElement>("li[role=treeitem] > .row") ?? []].find((r) => r.querySelector(".name")?.textContent === name) ?? null;
  }

  private rowAt(id: string, name: string): Point | null {
    const row = this.row(id, name);
    const frame = row && this.page(id, "#tree li")?.frame;
    if (!row || !frame || !this.leaf(id)) return null;
    const at = offsetWithin(frame, this.root);
    const box = row.getBoundingClientRect();
    return { x: at.x + box.left + Math.min(70, box.width / 3), y: at.y + box.top + box.height / 2 };
  }

  private headerAt(id: string): Point | null {
    const header = this.header(id);
    return header && headerPoint(this.root, header);
  }

  private center(element: HTMLElement | null): Point | null {
    if (!element) return null;
    const at = offsetWithin(element, this.root);
    return { x: at.x + element.offsetWidth / 2, y: at.y + element.offsetHeight / 2 };
  }

  /** The middle of `element` as drawn, through any transform between it
   *  and the window. */
  private drawnCenter(element: HTMLElement | null): Point | null {
    if (!element) return null;
    const box = element.getBoundingClientRect();
    const root = this.root.getBoundingClientRect();
    const scale = root.width / this.root.offsetWidth;
    return { x: (box.left + box.width / 2 - root.left) / scale, y: (box.top + box.height / 2 - root.top) / scale };
  }

  private modalButton(label: string): HTMLElement | null {
    const buttons = this.q(MODAL)?.querySelectorAll<HTMLElement>("button") ?? [];
    return [...buttons].find((b) => b.textContent?.includes(label)) ?? null;
  }
}
