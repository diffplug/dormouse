/**
 * `dor open` with no path: a full-screen fuzzy file picker that shows which
 * handler each file opens with and why, and lets the person choose another
 * (`docs/specs/dor-tool.md` -> Choosing a file).
 */
import type { OpenHandlersResponse, PickerTerminal } from './types.js';
import { Ranker } from './fuzzy.js';
import { printable } from './terminal-text.js';
import {
  besidePanel, clip, dim, listWidth, openPickerScreen, packHints, PickerList, renderRow, SGR, shortPath, statusLine,
  textCells, wrap, type Key,
} from './picker-core.js';

export interface PickerChoice {
  /** Relative to the listing directory, `/`-separated. */
  file: string;
  /** The chosen handler; absent for the default `dor open` selects. */
  tool?: string;
}

export interface PickerOptions {
  terminal: PickerTerminal;
  /** Streams the files, batch by batch, until the listing ends. */
  listFiles(onFiles: (paths: string[]) => void, signal: AbortSignal): Promise<{ truncated: boolean }>;
  /** What could open a file; rejects when the host cannot say. */
  handlers(file: string): Promise<OpenHandlersResponse>;
  /** `--tool` fixed the handler. */
  fixedTool?: string;
  /** Shortens the config path shown under the handlers. */
  home?: string;
}

type HandlerState =
  | { status: 'loading' }
  | { status: 'ok'; response: OpenHandlersResponse }
  | { status: 'error'; message: string };

/** A drawn line, and the handler a click on it chooses (-1: the next one). */
interface Line { text: string; handler?: number }

const HANDLER_DEBOUNCE_MS = 30;
/** How often streamed files and slices of ranking redraw the screen. */
const REDRAW_MS = 50;

const NUMBER = new Intl.NumberFormat('en-US');
const FILE_HINTS = ['Select [↑↓]', 'Open [Enter]'];
const HANDLER_HINTS = [...FILE_HINTS, 'Handler [Tab]'];

export function runFilePicker(options: PickerOptions): Promise<PickerChoice | null> {
  const { terminal } = options;
  /** Null while listing, then whether the limit cut the listing short. */
  let listed: { truncated: boolean } | null = null;
  let handlerIndex = 0;
  let handlerFile: string | undefined;
  const handlerCache = new Map<string, HandlerState>();
  let handlerTimer: ReturnType<typeof setTimeout> | undefined;
  let handlerInFlight = false;
  /** Screen rows (0-based) whose click chooses a handler. */
  const handlerRows = new Map<number, number>();
  let redrawTimer: ReturnType<typeof setTimeout> | undefined;
  const listing = new AbortController();

  return new Promise((resolve) => {
    let done = false;
    const finish = (choice: PickerChoice | null) => {
      if (done) return;
      done = true;
      clearTimeout(handlerTimer);
      clearTimeout(redrawTimer);
      listing.abort();
      ranker.dispose();
      screen.close();
      resolve(choice);
    };

    /** Streamed files and ranking slices redraw at most every REDRAW_MS. */
    const ranker = new Ranker(() => {
      if (redrawTimer === undefined) redrawTimer = setTimeout(() => { redrawTimer = undefined; if (!done) render(); }, REDRAW_MS);
    });
    const list = new PickerList(ranker);

    const current = (): string | undefined => ranker.at(ranker.cursor);
    const handlersOf = (state?: HandlerState) => state?.status === 'ok' ? state.response.handlers : [];

    /** At most one read in flight: holding an arrow key asks only about where it stops. */
    const requestHandlers = () => {
      clearTimeout(handlerTimer);
      const file = current();
      if (file !== handlerFile) {
        handlerFile = file;
        handlerIndex = 0;
      }
      if (options.fixedTool !== undefined || file === undefined || handlerCache.has(file) || handlerInFlight) return;
      handlerTimer = setTimeout(() => {
        handlerInFlight = true;
        handlerCache.set(file, { status: 'loading' });
        render();
        options.handlers(file).then(
          response => handlerCache.set(file, { status: 'ok', response }),
          (error: unknown) => handlerCache.set(file, { status: 'error', message: error instanceof Error ? error.message : String(error) }),
        ).finally(() => {
          handlerInFlight = false;
          if (done) return;
          requestHandlers();
          render();
        });
      }, HANDLER_DEBOUNCE_MS);
    };

    /** Choosing a handler also holds its file under the cursor as results arrive. */
    const chooseHandler = (index: number) => {
      handlerIndex = index;
      ranker.select(ranker.cursor);
    };
    const cycleHandler = (delta: number) => {
      const file = current();
      if (file === undefined) return;
      const count = handlersOf(handlerCache.get(file)).length;
      if (count > 1) chooseHandler((handlerIndex + delta + count) % count);
    };

    const accept = () => {
      ranker.flush();
      const file = current();
      if (file === undefined) return;
      // The chosen handler belongs to `handlerFile`; a query edit in the same
      // input chunk as Enter can change the file before a render resets it.
      // The first handler is the default and opens without `--tool`, so a host
      // refusing the handler read still leaves the file openable.
      const handler = handlerIndex > 0 && file === handlerFile ? handlersOf(handlerCache.get(file))[handlerIndex] : undefined;
      finish(handler ? { file, tool: handler.tool } : { file });
    };

    const onKeys = (keys: Key[]) => {
      for (const key of keys) {
        if (!list.key(key)) switch (key.kind) {
          case 'nextHandler': cycleHandler(1); break;
          case 'previousHandler': cycleHandler(-1); break;
          case 'enter': accept(); break;
          case 'cancel': finish(null); break;
          case 'click': {
            const handler = handlerRows.get(key.row);
            const columns = terminal.columns();
            if (handler !== undefined && (key.column >= listWidth(columns) + 2 || key.row > list.rows)) {
              if (handler < 0) cycleHandler(1);
              else chooseHandler(handler);
            } else if (list.click(key.row, key.column, columns)) accept();
            break;
          }
        }
        if (done) return;
      }
      // A query edit restarts ranking; without a slice now, this frame would
      // paint an empty list until the deferred scan catches up.
      ranker.seed();
      render();
    };

    const render = () => {
      const total = `${NUMBER.format(ranker.size)}${!listed ? '…' : listed.truncated ? '+ · capped, run from a subfolder' : ''}`;
      const count = `${NUMBER.format(ranker.count)}${ranker.scanning ? '…' : ''}/${total}`;
      const frame = list.layout(terminal, count);
      const { columns, rows, panel, width, cursor, lines } = frame;

      const file = current();
      if (file !== handlerFile) requestHandlers();
      handlerRows.clear();
      const state = file === undefined ? undefined : handlerCache.get(file);
      const handlers = handlersOf(state);
      const hints = handlers.length > 1 ? HANDLER_HINTS : FILE_HINTS;
      const fixed = options.fixedTool;
      const panelLines: Line[] = [];
      if (panel) {
        const side = columns - width - 3;
        for (const hint of packHints(hints, side)) panelLines.push({ text: dim(hint) });
        panelLines.push({ text: '' }, { text: `${SGR.bold}Opens with${SGR.reset}` });
        const plain = (text: string) => {
          for (const line of wrap(text, side)) panelLines.push({ text: dim(line) });
        };
        if (fixed !== undefined) {
          panelLines.push({ text: `${SGR.accent}›${SGR.reset} ${SGR.bold}${clip(printable(fixed), side - 2)}${SGR.reset}` },
            { text: dim('    chosen by --tool') });
        } else if (state?.status === 'error') {
          plain(`Unknown: ${printable(state.message)}`);
          panelLines.push({ text: '' });
          plain('Enter opens it as dor open would.');
        } else if (state?.status === 'ok') {
          const config = shortPath(state.response.config, options.home);
          handlers.forEach((handler, index) => {
            const chosen = index === handlerIndex;
            const name = clip(printable(handler.tool), side - 4 - (index === 0 ? 10 : 0));
            panelLines.push({ handler: index, text: `${chosen ? `${SGR.accent}›${SGR.reset} ${SGR.bold}` : '  '}${name}${SGR.reset}${index === 0 ? dim('  default') : ''}` });
            for (const detail of [handler.description, handler.reason]) {
              for (const line of wrap(printable(detail), side - 4)) panelLines.push({ handler: index, text: `    ${dim(line)}` });
            }
          });
          if (!handlers.length) plain(`Nothing opens this file. Add an open rule to ${config}.`);
          else panelLines.push({ text: '' }, { text: dim(clip(`rules: ${config}`, side)) });
        } else if (file !== undefined) panelLines.push({ text: dim('  …') });
      }
      for (let row = 0; row < list.rows; row++) {
        const index = list.scroll + row;
        const item = ranker.at(index);
        let line = '';
        if (ranker.size === 0 && row === 0) line = dim(listed ? '  No files here' : '  Listing files…');
        else if (item !== undefined) {
          const cells = textCells(item, ranker.highlights(item), item.lastIndexOf('/') + 1);
          line = renderRow(cells, index === cursor, width, 'start');
        }
        if (panel) {
          const side = panelLines[row];
          line = besidePanel(line, width, side?.text ?? '');
          if (side?.handler !== undefined) handlerRows.set(row + 1, side.handler);
        }
        lines.push(line);
      }
      if (!panel) {
        if (fixed !== undefined) lines.push(clip(`→ ${printable(fixed)} (--tool)`, columns));
        else if (!state || state.status === 'loading') lines.push(dim('→ …'));
        else if (state.status === 'error') lines.push(dim(clip(`→ unknown: ${printable(state.message)}`, columns)));
        else if (!handlers.length) lines.push(dim(clip('→ nothing opens this file', columns)));
        else {
          const handler = handlers[handlerIndex];
          const position = handlers.length > 1 ? ` (${handlerIndex + 1}/${handlers.length})` : '';
          const head = `→ ${printable(handler.tool)}${position}`;
          lines.push(statusLine(head, ` · ${printable(handler.description)} · ${printable(handler.reason)}`, columns));
          if (handlers.length > 1) handlerRows.set(rows - 2, -1);
        }
        lines.push(dim(clip(hints.join('  '), columns)));
      }

      // Handler replies and ranking ticks often change nothing visible.
      screen.paint(frame);
    };

    const screen = openPickerScreen(terminal, onKeys, () => { if (!done) render(); });
    render();
    options.listFiles(paths => ranker.add(paths), listing.signal).then(
      result => { listed = result; },
      () => { listed = { truncated: false }; },
    ).finally(() => { if (!done) render(); });
  });
}
