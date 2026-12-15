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
 * A terminal coding agent at its prompt: it takes what the reader pastes (a
 * bracketed paste shows as one line, as agents show one) and types, and on
 * Enter goes to work, which the tour prints for it (`./rsi-tour.ts`), until
 * Ctrl+C.
 */
export function startAgent(send: (data: string) => void, onExit: (exitCode?: number) => void): InteractiveProgram {
  let asking = true;
  let pastes = 0;
  return {
    start: () => send(agent.banner() + agent.prompt()),
    handleInput: (data) => {
      if (data.includes("\x03")) {
        send("\r\n");
        onExit(0);
      } else if (!asking) {
        return;
      } else if (data.startsWith(PASTE_START)) {
        const pasted = data.slice(PASTE_START.length, data.indexOf(PASTE_END));
        send(`${DIM}[Pasted text #${++pastes} +${pasted.split("\n").length} lines]${RESET} `);
      } else if (data === "\r") {
        asking = false;
        send("\r\n\r\n");
      } else if (data === "\x7f") {
        send("\b \b");
      } else {
        send(data);
      }
    },
    dispose: () => {},
  };
}
