import { BOLD, DIM, RESET, fg } from "dormouse-lib/lib/ansi";

const YELLOW = fg(33);
const GREEN = fg(32);
const RED = fg(31);
const ORANGE = fg(91);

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
