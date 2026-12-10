import { BOLD, DIM, RESET, fg } from "dormouse-lib/lib/ansi";

/**
 * A git log TUI for the copy-paste demo, run on the fake PTY: full screen, it
 * turns on mouse reporting as such programs do, so a click in it is the
 * program's, and it moves its highlight to the commit clicked. It draws to the
 * terminal's size and again on each resize.
 */

interface Commit {
  hash: string;
  author: string;
  when: string;
  subject: string;
}

export const COMMITS: readonly Commit[] = [
  { hash: "4f2a9c1", author: "MK", when: "2h", subject: "Debounce the search box on the habits page" },
  { hash: "b81e07d", author: "JS", when: "3h", subject: "Fix the streak count across a DST change" },
  { hash: "9c3d5e2", author: "MK", when: "5h", subject: "Add a dark mode toggle to settings" },
  { hash: "e17f4a8", author: "AR", when: "1d", subject: "Retry the sync when the token expires" },
  { hash: "2d6b0f3", author: "JS", when: "1d", subject: "Move the D1 migrations into their own folder" },
  { hash: "7a4c812", author: "AR", when: "2d", subject: "Cache the weekly chart between renders" },
  { hash: "c05e9b6", author: "MK", when: "2d", subject: "Show the empty state before the first habit" },
  { hash: "5e8f1d4", author: "JS", when: "3d", subject: "Bump wrangler to 4.38" },
];

const ESC = "\x1b";
// The shortcut legend at the bottom clips at the right edge on a narrow grid.
const ENTER = `${ESC}[?1049h${ESC}[?7l${ESC}[?25l${ESC}[?1000h${ESC}[?1002h${ESC}[?1006h`;
const GREEN = fg(32);
const YELLOW = fg(33);
const BLUE = fg(34);
const CYAN = fg(36);
const SELECTED = `${ESC}[44m${ESC}[97m`;

/** The screen row (0-based) the first commit is drawn on. */
export const FIRST_COMMIT_ROW = 1;
/** Where each commit's hash starts, in columns. */
export const HASH_COLUMN = 2;

const pad = (text: string, width: number) => (text.length >= width ? text.slice(0, width) : text + " ".repeat(width - text.length));

function frame(cols: number, rows: number, selected: number): string {
  const inner = Math.max(10, cols - 2);
  const title = `${BOLD}${GREEN}[4]${RESET}${GREEN}─Commits${RESET}${DIM}─Reflog${RESET}`;
  const titleLength = "[4]─Commits─Reflog".length;
  const top = `${GREEN}╭─${RESET}${title}${GREEN}${"─".repeat(Math.max(0, inner - 1 - titleLength))}╮${RESET}`;
  const count = ` ${selected + 1} of ${COMMITS.length} `;
  const bottom = `${GREEN}╰${"─".repeat(Math.max(0, inner - count.length - 1))}${RESET}${count}${GREEN}─╯${RESET}`;
  const lines = [top];
  for (let row = 0; row < rows - 3; row++) {
    const commit = COMMITS[row];
    if (!commit) {
      lines.push(`${GREEN}│${RESET}${" ".repeat(inner)}${GREEN}│${RESET}`);
      continue;
    }
    const plain = ` ${commit.hash} ${pad(commit.author, 2)} ${pad(commit.when, 3)} ${commit.subject}`;
    const body = pad(plain, inner);
    const drawn = row === selected
      ? `${SELECTED}${body}${RESET}`
      : ` ${YELLOW}${commit.hash}${RESET} ${CYAN}${pad(commit.author, 2)}${RESET} ${DIM}${pad(commit.when, 3)}${RESET} ${body.slice(plain.length - commit.subject.length)}`;
    lines.push(`${GREEN}│${RESET}${drawn}${GREEN}│${RESET}`);
  }
  lines.push(bottom);
  lines.push(`${BLUE}Squash: s${RESET} | ${BLUE}Fixup: f${RESET} | ${BLUE}Reword: r${RESET} | ${BLUE}Drop: d${RESET}${DIM}  ? help${RESET}`);
  return lines.map((line, i) => `${ESC}[${i + 1};1H${line}`).join("");
}

/** A running TUI: `draw` repaints it, and `input` reads what the terminal
 *  sends it (its mouse reports). */
export function gitLogTui(write: (data: string) => void) {
  let size = { cols: 80, rows: 24 };
  let selected = 0;
  const draw = () => write(`${ESC}[2J${frame(size.cols, size.rows, selected)}`);
  return {
    start(cols: number, rows: number) {
      size = { cols, rows };
      write(ENTER);
      draw();
    },
    resize(cols: number, rows: number) {
      size = { cols, rows };
      draw();
    },
    select(index: number) {
      selected = index;
      draw();
    },
    input(data: string) {
      // SGR mouse reports: a press of the primary button picks the commit under it.
      for (const [, button, , y, kind] of data.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
        if (kind !== "M" || Number(button) !== 0) continue;
        const index = Number(y) - 1 - FIRST_COMMIT_ROW;
        if (index >= 0 && index < COMMITS.length && index !== selected) {
          selected = index;
          draw();
        }
      }
    },
  };
}
