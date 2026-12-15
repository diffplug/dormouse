import { BOLD, DIM, RESET, fg } from "dormouse-lib/lib/ansi";
import type { InteractiveProgram } from "../../lib/tutorial-shell";

/** The command the demo's coding agent runs as. */
export const AGENT_PROGRAM = "claude";

const YELLOW = fg(33);
const GREEN = fg(32);
const RED = fg(31);
const ORANGE = fg(91);
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** One beat of a scripted agent run: text it prints after `ms` (computed then,
 *  for what an earlier act learned), or something it does to the demo's world
 *  (writing a file, restarting a Tool). */
export type AgentStep = { ms: number; print: string | (() => string) } | { ms: number; act: () => void | Promise<void> };

export interface AgentScript {
  steps: AgentStep[];
  /** Called once the run has printed its last step. */
  onDone?: () => void;
}

const lines = (...rows: string[]) => rows.join("\r\n") + "\r\n";

/** The agent's chrome, in the shape a terminal coding agent draws. */
export const agent = {
  banner: () => lines(`${ORANGE}✻${RESET} ${BOLD}Claude Code${RESET} ${DIM}· ~/acorn${RESET}`, ""),
  tool: (verb: string, what: string, detail = "") => lines(`${YELLOW}●${RESET} ${BOLD}${verb}${RESET}(${what})${detail ? ` ${detail}` : ""}`),
  result: (text: string) => lines(`  ${DIM}⎿  ${text}${RESET}`),
  diff: (added: number, removed: number) => `${GREEN}+${added}${RESET} ${RED}-${removed}${RESET}`,
  say: (...text: string[]) => lines("", ...text.map((t) => `${YELLOW}●${RESET} ${t}`), ""),
  thinking: (text: string) => lines(`${ORANGE}✻${RESET} ${DIM}${text}…${RESET}`),
  done: (seconds: number) => lines(`${DIM}✻ Worked for ${seconds}s${RESET}`),
  prompt: () => `${YELLOW}>${RESET} `,
};

/**
 * A terminal coding agent with a script: it waits at its prompt for what the
 * reader pastes and types (a bracketed paste shows as one line, as agents
 * show one), plays `script` on Enter, then waits again until Ctrl+C.
 */
export function startAgent(script: AgentScript, send: (data: string) => void, onExit: (exitCode?: number) => void): InteractiveProgram {
  let state: "asking" | "working" | "idle" = "asking";
  let pastes = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const wait = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      resolve();
    }, ms);
    timers.add(timer);
  });
  const stop = () => {
    state = "idle";
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };
  const play = async () => {
    for (const step of script.steps) {
      await wait(step.ms);
      if (state !== "working") return;
      if ("print" in step) send(typeof step.print === "string" ? step.print : step.print());
      else await step.act();
    }
    if (state !== "working") return;
    state = "idle";
    send(agent.prompt());
    script.onDone?.();
  };
  return {
    start: () => send(agent.banner() + agent.prompt()),
    handleInput: (data) => {
      if (data.includes("\x03")) {
        stop();
        send("\r\n");
        onExit(0);
        return;
      }
      if (state !== "asking") return;
      if (data.startsWith(PASTE_START)) {
        const pasted = data.slice(PASTE_START.length, data.indexOf(PASTE_END));
        send(`${DIM}[Pasted text #${++pastes} +${pasted.split("\n").length} lines]${RESET} `);
      } else if (data === "\r") {
        state = "working";
        send("\r\n\r\n");
        void play().catch((error: unknown) => console.error(error));
      } else {
        send(data);
      }
    },
    dispose: stop,
  };
}
