import { BOLD, DIM, RESET, fg } from "dormouse-lib/lib/ansi";
import type { InteractiveProgram } from "../../lib/tutorial-shell";

/** The command the demo's coding agent runs as. */
export const AGENT_PROGRAM = "claude";

const YELLOW = fg(33);
const GREEN = fg(32);
const RED = fg(31);
const ORANGE = fg(91);

/** One beat of a scripted agent run: text it prints after `ms`, or something
 *  it does to the demo's world (writing a file, restarting a Tool). */
export type AgentStep = { ms: number; print: string } | { ms: number; act: () => void | Promise<void> };

export interface AgentScript {
  /** What the reader asked for: the Improve modal's prompt, or a typed one. */
  ask: string;
  steps: AgentStep[];
  /** Settles once the run has printed its last step. */
  onDone?: () => void;
}

const lines = (...rows: string[]) => rows.join("\r\n") + "\r\n";

/** The agent's chrome, in the shape a terminal coding agent draws. */
export const agent = {
  banner: () => lines(`${ORANGE}✻${RESET} ${BOLD}Claude Code${RESET} ${DIM}· /Users/you/acorn${RESET}`, ""),
  ask: (text: string) => lines(`${YELLOW}>${RESET} ${text}`, ""),
  tool: (verb: string, what: string, detail = "") => lines(`${YELLOW}●${RESET} ${BOLD}${verb}${RESET} ${what}${detail ? ` ${detail}` : ""}`),
  result: (text: string) => lines(`  ${DIM}⎿ ${text}${RESET}`),
  diff: (added: number, removed: number) => `${GREEN}+${added}${RESET} ${RED}-${removed}${RESET}`,
  say: (...text: string[]) => lines("", ...text, ""),
  thinking: (text: string) => lines(`${ORANGE}✻${RESET} ${DIM}${text}…${RESET}`),
  done: (seconds: number) => lines(`${DIM}✻ Worked for ${seconds}s${RESET}`),
  prompt: () => `${YELLOW}>${RESET} `,
};

/** Plays `script` in a terminal, then waits at its prompt until Ctrl+C. */
export function startAgent(script: AgentScript, send: (data: string) => void, onExit: (exitCode?: number) => void): InteractiveProgram {
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const wait = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      resolve();
    }, ms);
    timers.add(timer);
  });
  const play = async () => {
    send(agent.banner());
    send(agent.ask(script.ask));
    for (const step of script.steps) {
      await wait(step.ms);
      if (stopped) return;
      if ("print" in step) send(step.print);
      else await step.act();
    }
    if (stopped) return;
    send(agent.prompt());
    script.onDone?.();
  };
  return {
    start: () => void play().catch((error: unknown) => console.error(error)),
    handleInput: (data) => {
      if (!data.includes("\x03")) return;
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      send("\r\n");
      onExit(0);
    },
    dispose: () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
    },
  };
}
