import { BOLD, DIM, OSC_COMMAND_START, OSC_PROMPT_END, OSC_PROMPT_START, RESET, fg, oscCommandLine, oscCwd, promptFor } from "dormouse-lib/lib/ansi";
import { toolImproveFacts, toolImprovePrompt } from "dormouse-lib/components/wall/tool-improve-prompt";
import { CHAPTERS, TOUR_LENGTH, type ChapterId } from "./chapters";
import { agent } from "./rsi-agent";
import { AGENT_EDIT, workSummary } from "./folderview-versions";
import { CWD, FOLDERVIEW_JS, FOLDERVIEW_PORT, FOLDERVIEW_RUN, FOLDERVIEW_TOOL } from "./project";
import { between, easeInOut, lerp } from "./scroll";

/**
 * The /rsi demo's tour, as a pure function of how far down the page the
 * reader has scrolled: `frameAt(x)` is everything the window shows there.
 * Beats are laid end to end down the page, and each says what it adds to the
 * frame, `t` of the way through it. Nothing plays in time, so any scroll
 * position, forward or back, is one frame away (`./rsi-stage.ts` shows it).
 */

/** The demo's Surfaces, every one of them there from the start. */
export const IDS = {
  terminal: "surface:1",
  browser: "surface:2",
  tool: "surface:3",
  code: "surface:4",
  markdown: "surface:5",
  agent: "surface:6",
  /** The Tool once the agent restarts it in place: a Session of its own, so
   *  each version's page stays loaded. */
  improved: "surface:7",
} as const;

/** The Tool's params, as `dor tool folderview` makes them from the project's
 *  `dormouse.yml`. */
export const TOOL_PARAMS = {
  surfaceType: "tool",
  cwd: CWD,
  command: FOLDERVIEW_RUN,
  toolRender: "iframe",
  toolScope: "project",
  toolPort: "announced",
  toolName: FOLDERVIEW_TOOL,
  toolOrigin: { file: `${CWD}/dormouse.yml` },
};

/** What "Improve this Tool" knows of it. */
export const IMPROVE_FACTS = toolImproveFacts(IDS.tool, TOOL_PARAMS)!;

/** What the reader asks the agent for. */
const WISH = "show each file's line count, and what changed since main";

/** What the cursor points at, found in the window as it is drawn. */
export type Target =
  | "rest" | "terminalHeader" | "openIn" | "inDormouse" | "codeRow" | "markdownRow"
  | "previewClose" | "toolHeader" | "improve" | "copyPrompt" | "openTerminal" | "srcRow";

export interface Frame {
  /** The Wall's panes, as `dor arrange` takes them. */
  layout: string;
  /** The screens of the two terminals the tour writes, whole. */
  terminal: string;
  agent: string;
  /** The terminal's server has its port open. */
  listening: boolean;
  /** The terminal context open on a pane: its menu, or its Open in… list. */
  menu: "terminal" | "openIn" | "tool" | null;
  improve: boolean;
  /** How far the terminal has folded behind the browser, and whether it is
   *  gone behind it. */
  fold: number;
  folded: boolean;
  /** How far each page is lifted off its terminal. */
  doors: number;
  /** The row the Tool's page shows selected. */
  selected: "folderview.js" | "README.md" | null;
  /** The improved Tool's `src` folder is open. */
  srcOpen: boolean;
  /** folderview.js on disk is the agent's. */
  edited: boolean;
  cursor: { from: Target; to: Target; k: number; pressed: boolean; shown: boolean };
}

interface Beat {
  chapter: ChapterId;
  /** Its share of its chapter's length down the page. */
  weight: number;
  apply(f: Frame, t: number): void;
}

const GREEN = fg(32);
const CYAN = fg(36);
const PROMPT = promptFor("~/acorn");

/** A shell's prompt, with what is typed at it so far. */
const prompt = (typed = "") => `${oscCwd(CWD)}${OSC_PROMPT_START}${PROMPT}${OSC_PROMPT_END}${typed}`;

/** A prompt that ran `command`, marked as Dormouse's shell integration marks one. */
const ran = (command: string) => `${prompt(command)}\r\n${oscCommandLine(command)}${OSC_COMMAND_START}`;

/** One request the plain run's server answered, as it logs one. */
const served = (time: string, path: string) => `${DIM}${time}${RESET} ${BOLD}GET${RESET} ${path} ${GREEN}200${RESET}\r\n`;

const LISTENING = `${GREEN}➜${RESET}  folderview on ${CYAN}http://localhost:${BOLD}${FOLDERVIEW_PORT}${RESET}${CYAN}/${RESET}\r\n`;

const beat = (chapter: ChapterId, weight: number, apply: (f: Frame, t: number) => void): Beat => ({ chapter, weight, apply });

/** Moves the cursor from where the last glide left it to `to`. */
const glide = (chapter: ChapterId, to: Target, weight = 0.6): Beat =>
  beat(chapter, weight, (f, t) => { f.cursor = { from: f.cursor.to, to, k: easeInOut(t), pressed: false, shown: true }; });

/** The cursor presses where it is, through the first half of the beat, and
 *  the press does `then`. */
const press = (chapter: ChapterId, weight: number, then?: (f: Frame, t: number) => void): Beat =>
  beat(chapter, weight, (f, t) => {
    f.cursor = { ...f.cursor, pressed: t < 0.5 };
    then?.(f, t);
  });

/** Types `text` into one of the tour's terminals as far as the reader has scrolled. */
const typing = (chapter: ChapterId, screen: "terminal" | "agent", text: string, weight: number): Beat =>
  beat(chapter, weight, (f, t) => {
    f.cursor.shown = false;
    f[screen] += text.slice(0, Math.round(between(t, 0, 0.9) * text.length));
  });

/** `left` beside `right`, `right`'s share going from `from` to `to` percent:
 *  a split opening or closing as the reader scrolls. */
const share = (left: string, right: string, from: number, to: number) => (f: Frame, t: number) => {
  const k = Math.round(lerp(from, to, easeInOut(t)));
  f.layout = k >= 100 ? right : k <= 0 ? left : `${left} ${100 - k}% | ${right} ${k}%`;
};

/** The agent prints `text`. */
const says = (text: string, weight = 0.7): Beat => beat("agent", weight, (f) => { f.agent += text; });

const PASTED = toolImprovePrompt(IMPROVE_FACTS, "modify").split("\n").length;

const BEATS: Beat[] = [
  // 1. Run a script that serves the folder.
  typing("run", "terminal", FOLDERVIEW_RUN, 1.6),
  beat("run", 1.2, (f) => {
    f.terminal = ran(FOLDERVIEW_RUN) + LISTENING;
    f.listening = true;
  }),

  // 2. The terminal knows its port: open it beside it.
  glide("open", "terminalHeader"),
  press("open", 0.4, (f) => { f.menu = "terminal"; }),
  glide("open", "openIn", 0.4),
  press("open", 0.4, (f) => { f.menu = "openIn"; }),
  glide("open", "inDormouse", 0.4),
  press("open", 1.4, (f, t) => {
    f.menu = null;
    share(IDS.terminal, IDS.browser, 0, 50)(f, between(t, 0, 0.6));
    if (t > 0.3) f.terminal += served("10:24:07", "/") + served("10:24:07", "/list?dir=");
  }),

  // 3. Fold the terminal back behind the browser; under cover of it, the
  // project's own Tool takes the browser's place and fills the window.
  beat("fold", 2.4, (f, t) => {
    f.cursor.shown = false;
    f.fold = t;
  }),
  beat("fold", 1.4, (f, t) => {
    f.folded = true;
    share(IDS.terminal, IDS.tool, 50, 100)(f, t);
  }),

  // 4. A click in the folder previews the file: the Tool's own source.
  glide("code", "codeRow"),
  press("code", 2.4, (f, t) => {
    f.selected = "folderview.js";
    share(IDS.tool, IDS.code, 0, 50)(f, between(t, 0, 0.5));
  }),

  // 5. Markdown opens as a document, in the same preview pane.
  glide("markdown", "markdownRow"),
  press("markdown", 2.4, (f) => {
    f.selected = "README.md";
    f.layout = `${IDS.tool} 50% | ${IDS.markdown} 50%`;
  }),

  // 6. Behind each page, the terminal that serves it.
  beat("explode", 1, (f, t) => {
    f.cursor.shown = false;
    f.doors = t;
  }),

  // 7. Wish it were different: close the preview, and improve the Tool from its context.
  glide("wish", "previewClose"),
  press("wish", 0.8, (f, t) => share(IDS.tool, IDS.markdown, 50, 0)(f, between(t, 0, 0.6))),
  glide("wish", "toolHeader"),
  press("wish", 0.5, (f) => { f.menu = "tool"; }),
  glide("wish", "improve", 0.5),
  press("wish", 1, (f) => {
    f.menu = null;
    f.improve = true;
  }),
  glide("wish", "copyPrompt", 0.5),
  press("wish", 0.5),
  glide("wish", "openTerminal", 0.5),
  press("wish", 1, (f, t) => {
    f.improve = false;
    f.agent = prompt();
    share(IDS.tool, IDS.agent, 0, 50)(f, between(t, 0, 0.6));
  }),

  // 8. An agent at the Tool's source: paste the prompt, say what you want.
  typing("agent", "agent", "claude", 0.6),
  beat("agent", 0.5, (f) => { f.agent = ran("claude") + agent.banner() + agent.prompt(); }),
  says(`${DIM}[Pasted text #1 +${PASTED} lines]${RESET} `, 0.5),
  typing("agent", "agent", WISH, 1.6),
  says("\r\n\r\n", 0.5),
  says(agent.thinking("Reading the Tool")),
  says(agent.tool("Read", "folderview.js") + agent.result(`Read ${FOLDERVIEW_JS.split("\n").length} lines`)),
  says(agent.tool("Bash", "git diff --stat main") + agent.result(workSummary())),
  beat("agent", 0.8, (f) => {
    f.edited = true;
    const removals = `${AGENT_EDIT.del} removal${AGENT_EDIT.del === 1 ? "" : "s"}`;
    f.agent += agent.tool("Update", "folderview.js")
      + agent.result(`Updated folderview.js with ${AGENT_EDIT.add} additions and ${removals}  ${agent.diff(AGENT_EDIT.add, AGENT_EDIT.del)}`);
  }),
  says(agent.say("A GET /stats route gives each file its line count and its change since main; the page badges each row from it.", "Restarting the Tool so you can see it:")),
  // `dor ensure --restart` restarts the Tool in place, as `dor skill tools` teaches.
  beat("agent", 1.2, (f) => {
    f.agent += agent.tool("Bash", `dor ensure --restart --cwd ~/acorn -- ${FOLDERVIEW_RUN}`)
      + agent.result(`restarted ${IDS.tool}  [running]  "${FOLDERVIEW_RUN}"`);
    f.layout = `${IDS.improved} 50% | ${IDS.agent} 50%`;
  }),
  says(agent.say("Done. Every row shows its line count; changed files show +/− and M or A, and a folder sums what changed inside it.") + agent.done(14) + agent.prompt()),

  // 9. The Tool, restarted in place, is the one the reader wished for.
  glide("improved", "srcRow"),
  press("improved", 1.6, (f) => { f.srcOpen = true; }),
];

/** Where each beat starts and how long it is, in scroll units: each chapter's
 *  length shared among its beats by their weights. */
const WEIGHTS = new Map<ChapterId, number>();
for (const { chapter, weight } of BEATS) WEIGHTS.set(chapter, (WEIGHTS.get(chapter) ?? 0) + weight);
const SPANS: number[] = [];
const STARTS: number[] = [];
for (let i = 0, x = 0; i < BEATS.length; x += SPANS[i++]) {
  const { chapter, weight } = BEATS[i];
  STARTS.push(x);
  SPANS.push((weight / WEIGHTS.get(chapter)!) * CHAPTERS.find((c) => c.id === chapter)!.span);
}

/** The window `x` scroll units down the tour: every beat before `x` done,
 *  the one at `x` as far through as the reader is. */
export function frameAt(x: number): Frame {
  const f: Frame = {
    layout: IDS.terminal,
    terminal: prompt(),
    agent: "",
    listening: false,
    menu: null,
    improve: false,
    fold: 0,
    folded: false,
    doors: 0,
    selected: null,
    srcOpen: false,
    edited: false,
    cursor: { from: "rest", to: "rest", k: 1, pressed: false, shown: false },
  };
  for (let i = 0; i < BEATS.length && STARTS[i] <= x; i++) BEATS[i].apply(f, Math.min(1, (x - STARTS[i]) / SPANS[i]));
  // Past the end the window is the reader's, and their pointer the only one.
  if (x >= TOUR_LENGTH) f.cursor.shown = false;
  return f;
}
