/**
 * What the full-screen fuzzy pickers share — `dor open`'s file picker and
 * `dor tool`'s Tool picker: the alternate-screen session, raw key decoding, a
 * frame painter that rewrites only changed rows, the query and selection over
 * a `Ranker`, and text measured in terminal columns.
 */
import type { PickerTerminal } from './types.js';
import type { Ranker } from './fuzzy.js';
import { printable, stripControls } from './terminal-text.js';

const ESC = '\x1b';
const CSI = `${ESC}[`;
export const SGR = {
  reset: `${CSI}0m`, bold: `${CSI}1m`, dim: `${CSI}2m`,
  match: `${CSI}1;36m`, accent: `${CSI}1;33m`,
};
export const dim = (text: string) => `${SGR.dim}${text}${SGR.reset}`;
const ENTER_SCREEN = `${CSI}?1049h${CSI}?1000h${CSI}?1006h${CSI}?2004h`;
const LEAVE_SCREEN = `${CSI}?2004l${CSI}?1006l${CSI}?1000l${CSI}?25h${CSI}?1049l`;
const DOUBLE_CLICK_MS = 400;
/** Wide enough for a list and a detail panel beside it. */
const PANEL_MIN_COLUMNS = 100;

/** Whether a terminal `columns` wide shows a panel beside the list. */
const hasPanel = (columns: number) => columns >= PANEL_MIN_COLUMNS;
/** Columns the list takes: all of them, or its share beside a panel. */
export const listWidth = (columns: number) => (hasPanel(columns) ? Math.floor(columns * 0.55) : columns);
/** A list row and the panel line beside it, which is `columns - width - 3` wide. */
export const besidePanel = (line: string, width: number, side: string) => `${padTo(line, width)} ${dim('│')} ${side}`;

/** A narrow terminal's status line: `head` bold, then `rest` dim, both clipped. */
export function statusLine(head: string, rest: string, columns: number): string {
  return `${SGR.bold}${clip(head, columns)}${SGR.reset}${dim(clip(rest, columns - displayWidth(head)))}`;
}

/** Takes the terminal over: the alternate screen, mouse and paste reporting,
 *  and raw input as picker keys, until `close`. */
export function openPickerScreen(terminal: PickerTerminal, onKeys: (keys: Key[]) => void, onResize: () => void) {
  let previousLines: readonly string[] = [];
  let previousSize = '';
  terminal.write(ENTER_SCREEN);
  const parse = keyParser();
  const stop = terminal.listen(chunk => onKeys(parse(chunk)), onResize);
  return {
    paint({ lines, columns, rows, cursorColumn }: ReturnType<PickerList['layout']>) {
      // Frames that change nothing visible stay silent, and real updates leave
      // unchanged rows alone. A resize invalidates the cache because the
      // terminal may reflow rows. Erasing before writing keeps a character in
      // the last column, where an erase after it would land on that character.
      const size = `${columns}x${rows}`;
      let out = '';
      lines.forEach((line, index) => {
        if (size === previousSize && line === previousLines[index]) return;
        out += `${CSI}${index + 1};1H${CSI}2K${line}${SGR.reset}`;
      });
      previousLines = lines;
      previousSize = size;
      if (out) terminal.write(`${CSI}?2026h${CSI}?25l${out}${CSI}1;${cursorColumn}H${CSI}?25h${CSI}?2026l`);
    },
    close() {
      stop();
      terminal.write(LEAVE_SCREEN);
    },
  };
}

/**
 * The query and the selection over a `Ranker`, as both pickers edit them: the
 * selection is held by item, so a resize or arriving results never move it.
 */
export class PickerList {
  query = '';
  /** The first listed item on screen. */
  scroll = 0;
  /** List rows in the last frame, from screen row 1. */
  rows = 0;
  private lastClick = { row: -1, at: 0 };

  constructor(private readonly ranker: Ranker) {}

  /** Applies a query or navigation key; false for a key the picker acts on itself. */
  key(key: Key): boolean {
    switch (key.kind) {
      case 'text': this.setQuery(this.query + key.text); return true;
      case 'backspace': this.setQuery(Array.from(this.query).slice(0, -1).join('')); return true;
      case 'clear': this.setQuery(''); return true;
      case 'word': this.setQuery(this.query.replace(/\S*\s*$/, '')); return true;
      case 'up': this.move(-1); return true;
      case 'down': this.move(1); return true;
      case 'pageUp': this.move(-Math.max(1, this.rows - 1)); return true;
      case 'pageDown': this.move(Math.max(1, this.rows - 1)); return true;
      case 'home': this.move(-Infinity); return true;
      case 'end': this.move(Infinity); return true;
      default: return false;
    }
  }

  private move(delta: number): void {
    const { ranker } = this;
    // A query and an arrow can arrive in one read, before the first paint.
    if (!ranker.count) ranker.seed();
    if (ranker.count > 0) ranker.select(Math.max(0, Math.min(ranker.count - 1, ranker.cursor + delta)));
  }

  /** Selects what a click lands on in the list of a terminal `columns` wide;
   *  true when it is a second click on the selected item, the double-click
   *  that accepts it. */
  click(row: number, column: number, columns: number): boolean {
    const index = this.scroll + row - 1;
    if (column >= listWidth(columns) || row < 1 || row > this.rows || index >= this.ranker.count) return false;
    const now = Date.now();
    const repeat = this.lastClick.row === row && now - this.lastClick.at < DOUBLE_CLICK_MS && index === this.ranker.cursor;
    this.lastClick = { row, at: now };
    this.ranker.select(index);
    return repeat;
  }

  /** Keep the selection visible. Narrow terminals reserve two rows for
   *  status and hints that would otherwise go in the side panel. */
  layout(terminal: PickerTerminal, count: string) {
    const available = terminal.columns();
    const columns = Math.max(20, available);
    const rows = Math.max(4, terminal.rows());
    const panel = hasPanel(available);
    this.rows = rows - (panel ? 1 : 3);
    const cursor = this.ranker.cursor;
    if (cursor < this.scroll) this.scroll = cursor;
    if (cursor >= this.scroll + this.rows) this.scroll = cursor - this.rows + 1;
    const shown = clip(printable(this.query), columns - 4 - count.length);
    const line = padTo(`${SGR.accent}>${SGR.reset} ${shown}`, columns - count.length) + dim(count);
    return { columns, rows, panel, width: listWidth(available), cursor, lines: [line], cursorColumn: 3 + displayWidth(shown) };
  }

  private setQuery(next: string): void {
    if (next === this.query) return;
    this.query = next;
    this.ranker.setQuery(next);
  }
}

/** Keys as the pickers act on them: a paste is text, a wheel notch an arrow. */
export type Key =
  | { kind: 'text'; text: string }
  | { kind: 'click'; row: number; column: number }
  | { kind: 'backspace' | 'clear' | 'word' | 'up' | 'down' | 'pageUp' | 'pageDown' | 'home' | 'end'
      | 'nextHandler' | 'previousHandler' | 'enter' | 'cancel' };

const CSI_KEYS: Record<string, Key['kind']> = {
  A: 'up', B: 'down', C: 'nextHandler', D: 'previousHandler', Z: 'previousHandler', H: 'home', F: 'end',
  '5~': 'pageUp', '6~': 'pageDown', '1~': 'home', '4~': 'end', '7~': 'home', '8~': 'end',
};
const CONTROL_KEYS: Record<string, Key['kind']> = {
  '\r': 'enter', '\n': 'enter', '\t': 'nextHandler', '\x7f': 'backspace', '\b': 'backspace',
  '\x03': 'cancel', '\x07': 'cancel', '\x04': 'cancel', '\x15': 'clear', '\x17': 'word',
  '\x10': 'up', '\x0e': 'down', '\x0b': 'up',
};
const PASTE_START = `${CSI}200~`;
const PASTE_END = `${CSI}201~`;

/** One chunk of raw terminal input, parsed with no earlier input. */
export const parseKeys = (chunk: string): Key[] => keyParser()(chunk);

/** An ESC that may be a sequence the next read completes: `ESC [` with only
 *  parameters after it, or `ESC O`. */
const UNFINISHED_SEQUENCE = /^\x1b(?:\[[0-9;<]*|O)$/;

/**
 * Raw terminal input as picker keys, one stdin read at a time. A paste and an
 * escape sequence may span reads: the parser stays inside a paste until its
 * end marker, and holds a sequence cut off at a read's end for the next one.
 * A lone ESC ending a read is Escape; unknown sequences are dropped. Rows and
 * columns of a click are 0-based.
 */
export function keyParser(): (chunk: string) => Key[] {
  let inPaste = false;
  let held = '';
  return input => {
    const chunk = held + input;
    held = '';
    const keys: Key[] = [];
    let i = 0;
    while (i < chunk.length) {
      if (inPaste) {
        const end = chunk.indexOf(PASTE_END, i);
        let stop = end;
        if (end < 0) {
          // Keep only the suffix that can still become a paste terminator.
          stop = Math.max(i, chunk.length - PASTE_END.length + 1);
          while (!PASTE_END.startsWith(chunk.slice(stop))) stop++;
          held = chunk.slice(stop);
        }
        if (stop > i) keys.push({ kind: 'text', text: stripControls(chunk.slice(i, stop).replace(/[\r\n\t]+/g, ' ')) });
        if (end < 0) break;
        inPaste = false;
        i = end + PASTE_END.length;
        continue;
      }
      if (chunk.startsWith(PASTE_START, i)) {
        inPaste = true;
        i += PASTE_START.length;
        continue;
      }
      const char = chunk[i];
      if (char === ESC) {
        const rest = chunk.slice(i);
        const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(rest);
        if (mouse) {
          const [whole, button, column, row, kind] = mouse;
          const code = Number(button);
          if (code === 64) keys.push({ kind: 'up' });
          else if (code === 65) keys.push({ kind: 'down' });
          else if (code === 0 && kind === 'M') keys.push({ kind: 'click', row: Number(row) - 1, column: Number(column) - 1 });
          i += whole.length;
          continue;
        }
        const sequence = /^\x1b(?:\[([0-9;]*)([A-Za-z~])|O([A-Za-z]))/.exec(rest);
        if (sequence) {
          const final = sequence[3] ?? (sequence[2] === '~' ? `${sequence[1].split(';')[0]}~` : sequence[2]);
          const kind = CSI_KEYS[final];
          if (kind) keys.push({ kind } as Key);
          i += sequence[0].length;
          continue;
        }
        if (UNFINISHED_SEQUENCE.test(rest)) {
          held = rest;
          break;
        }
        if (i === chunk.length - 1) { keys.push({ kind: 'cancel' }); break; }
        // Alt+key: drop the ESC and its key, a whole code point.
        i += chunk.codePointAt(i + 1)! > 0xffff ? 3 : 2;
        continue;
      }
      const control = CONTROL_KEYS[char];
      if (control) { keys.push({ kind: control } as Key); i++; continue; }
      const codePoint = chunk.codePointAt(i)!;
      const text = String.fromCodePoint(codePoint);
      if (stripControls(text) === text) {
        const last = keys[keys.length - 1];
        if (last?.kind === 'text') last.text += text;
        else keys.push({ kind: 'text', text });
      }
      i += text.length;
    }
    return keys;
  };
}

/** One drawn character of a list row. */
export interface Cell { text: string; style: string; width: number }

/** Match positions and the prefix boundary use UTF-16 offsets. A match can
 *  land inside a surrogate pair, so skip offsets the character loop passed. */
export function textCells(text: string, matches: readonly number[], dimBefore = 0, escape: (char: string) => string = printable): Cell[] {
  const cells: Cell[] = [];
  let index = 0, next = 0;
  for (const char of text) {
    const shown = escape(char);
    while (next < matches.length && matches[next] < index) next++;
    const style = matches[next] === index ? SGR.match : index < dimBefore ? SGR.dim : '';
    // Unescaped input is already one code point, including a surrogate pair.
    const width = shown === char ? clusterWidth(char) : displayWidth(shown);
    cells.push({ text: shown, style, width });
    index += char.length;
  }
  return cells;
}

/** Reserve two columns for the pointer. A clipped row loses its `cut` end to an ellipsis. */
export function renderRow(cells: readonly Cell[], selected: boolean, columns: number, cut: 'start' | 'end'): string {
  const width = columns - 2;
  let total = cells.reduce((sum, cell) => sum + cell.width, 0);
  if (total > width) {
    let start = 0;
    let end = cells.length;
    while (start < end && total > width - 1) {
      total -= (cut === 'start' ? cells[start++] : cells[--end]).width;
    }
    const ellipsis = { text: '…', style: SGR.dim, width: 1 };
    const kept = cells.slice(start, end);
    cells = cut === 'start' ? [ellipsis, ...kept] : [...kept, ellipsis];
  }
  const pointer = selected ? `${SGR.accent}›${SGR.reset} ` : '  ';
  let body = '';
  let style: string | undefined;
  for (const cell of cells) {
    if (cell.style !== style) body += `${SGR.reset}${selected ? SGR.bold : ''}${(style = cell.style)}`;
    body += cell.text;
  }
  return `${pointer}${body}${SGR.reset}`;
}

/** `path` with `home` spelled `~`. */
export function shortPath(path: string, home: string | undefined): string {
  return home && (path === home || path.startsWith(`${home}/`) || path.startsWith(`${home}\\`)) ? `~${path.slice(home.length)}` : path;
}

const graphemes = new Intl.Segmenter();

/** `text` split into grapheme clusters, the unit a terminal gives cells. */
export function clusters(text: string): string[] {
  return Array.from(graphemes.segment(text), ({ segment }) => segment);
}

/** Columns a grapheme cluster occupies, as xterm.js's `UnicodeGraphemesAddon`
 *  counts them: 0 for a lone mark or joiner; 2 for emoji presentation (its own,
 *  or a VS16's) and East Asian wide; else 1. A ZWJ sequence, a skin tone, or a
 *  flag is one cluster, so it takes its first character's width. */
export function clusterWidth(cluster: string): number {
  const code = cluster.codePointAt(0)!;
  if (/^(?:\p{M}|\u200d|[\ufe00-\ufe0f])/u.test(cluster)) return 0;
  if (cluster.includes('\ufe0f') || /^\p{Emoji_Presentation}/u.test(cluster)) return 2;
  if ((code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x20000 && code <= 0x3fffd)) return 2;
  return 1;
}

/** `line` less its last grapheme cluster, and the echo that erases every
 *  column the cluster fills; null for an empty line. A line editor's Backspace. */
export function backspace(line: string): { line: string; echo: string } | null {
  const last = clusters(line).pop();
  if (!last) return null;
  const back = '\b'.repeat(clusterWidth(last));
  return { line: line.slice(0, -last.length), echo: `${back}${' '.repeat(back.length)}${back}` };
}

/** Columns `text` fills, its SGR escapes taking none. */
export function displayWidth(text: string): number {
  if (text.length === 1) return clusterWidth(text);
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  let width = 0;
  for (const { segment } of graphemes.segment(plain)) width += clusterWidth(segment);
  return width;
}

/** Plain text cut to `width` columns, ending in `…` when cut. */
export function clip(text: string, width: number): string {
  if (width <= 0) return '';
  if (displayWidth(text) <= width) return text;
  let out = '';
  let used = 0;
  for (const { segment: cluster } of graphemes.segment(text)) {
    const next = clusterWidth(cluster);
    if (used + next > width - 1) break;
    out += cluster;
    used += next;
  }
  return `${out}…`;
}

/** Styled text padded with spaces to `width` columns. */
function padTo(text: string, width: number): string {
  return text + SGR.reset + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

/** Hints packed whole onto lines of at most `width` columns. */
export function packHints(hints: readonly string[], width: number): string[] {
  const lines: string[] = [];
  for (const hint of hints) {
    const last = lines[lines.length - 1];
    if (last !== undefined && displayWidth(`${last}  ${hint}`) <= width) lines[lines.length - 1] = `${last}  ${hint}`;
    else lines.push(clip(hint, width));
  }
  return lines;
}

/** Plain text broken at spaces into lines of at most `width` columns. */
export function wrap(text: string, width: number): string[] {
  if (width <= 1) return [];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word;
    if (displayWidth(candidate) <= width) { line = candidate; continue; }
    if (line) lines.push(line);
    line = clip(word, width);
  }
  if (line) lines.push(line);
  return lines;
}
