/**
 * `dor tool` with no name: a full-screen fuzzy picker over the Tools
 * `dor tool --list` reports (`docs/specs/dor-tool.md` -> Choosing a Tool).
 * Every field it draws is repo text, so each passes `printableExact`.
 */
import type { PickerTerminal, ToolListEntry, ToolListResponse } from './types.js';
import { Ranker } from './fuzzy.js';
import { approvalTag, printableExact, toolRunText, toolTags } from './terminal-text.js';
import {
  besidePanel, clip, dim, openPickerScreen, packHints, PickerList, renderRow, SGR, shortPath, statusLine,
  textCells, wrap, type Cell, type Key,
} from './picker-core.js';

export interface ToolPickerOptions {
  terminal: PickerTerminal;
  /** What `dor tool --list` answered; at least one Tool. */
  listing: ToolListResponse;
  /** Shortens the file paths shown for the highlighted Tool. */
  home?: string;
}

export function runToolPicker(options: ToolPickerOptions): Promise<ToolListEntry | null> {
  const { terminal, listing } = options;
  const tools = listing.tools;

  return new Promise((resolve) => {
    let done = false;
    const finish = (choice: ToolListEntry | null) => {
      if (done) return;
      done = true;
      ranker.dispose();
      screen.close();
      resolve(choice);
    };

    // Names are all there is to rank, and they are few: a scan slice redraws.
    const ranker = new Ranker(() => { if (!done) render(); });
    const list = new PickerList(ranker);
    const current = (): ToolListEntry | undefined => {
      const index = ranker.indexAt(ranker.cursor);
      return index === undefined ? undefined : tools[index];
    };

    const accept = () => {
      ranker.flush();
      const tool = current();
      if (tool) finish(tool);
    };

    const onKeys = (keys: Key[]) => {
      for (const key of keys) {
        if (!list.key(key)) switch (key.kind) {
          case 'enter': accept(); break;
          case 'cancel': finish(null); break;
          case 'click': if (list.click(key.row, key.column, terminal.columns())) accept(); break;
        }
        if (done) return;
      }
      ranker.seed();
      render();
    };

    const render = () => {
      const frame = list.layout(terminal, `${ranker.count}${ranker.scanning ? '…' : ''}/${tools.length}`);
      const { columns, panel, width, cursor, lines } = frame;
      const selected = current();
      const side = columns - width - 3;
      const panelLines = panel ? [...packHints(HINTS, side).map(dim), ''] : [];
      if (panel && selected) {
        const { name, scope, description } = selected;
        const path = scope === 'project' ? listing.project?.path ?? '' : listing.user.path;
        panelLines.push(`${SGR.bold}${clip(printableExact(name), side)}${SGR.reset}`);
        for (const line of wrap(tags(selected, listing).join('  '), side)) panelLines.push(dim(line));
        for (const line of wrap(`${scope}  ${printableExact(shortPath(path, options.home))}`, side)) panelLines.push(dim(line));
        panelLines.push('');
        for (const line of wrap(toolRunText(selected), side)) panelLines.push(line);
        if (description) {
          panelLines.push('');
          for (const paragraph of description.split('\n')) {
            const wrapped = wrap(printableExact(paragraph), side);
            panelLines.push(...(wrapped.length ? wrapped.map(dim) : ['']));
          }
        }
      }
      for (let row = 0; row < list.rows; row++) {
        const position = list.scroll + row;
        const index = ranker.indexAt(position);
        let line = '';
        if (index !== undefined) {
          const tool = tools[index];
          const command = tool.broken === undefined ? JSON.stringify(tool.run) : `[broken: ${tool.broken}]`;
          const cells = [
            ...textCells(tool.name, ranker.highlights(tool.name), 0, printableExact),
            GAP,
            ...textCells(command, [], command.length, printableExact),
          ];
          if (tool.shadowed) cells.push(GAP, ...SHADOWED);
          line = renderRow(cells, position === cursor, width, 'end');
        } else if (ranker.count === 0 && row === 0 && !ranker.scanning) line = dim('  No Tool matches');
        if (panel) line = besidePanel(line, width, panelLines[row] ?? '');
        lines.push(line);
      }
      if (!panel) {
        const summary = selected?.description?.split('\n').find(line => line.trim());
        lines.push(selected ? statusLine(`→ ${tags(selected, listing).join(' ')}`, summary ? ` · ${printableExact(summary)}` : '', columns) : '');
        lines.push(dim(clip(HINTS.join('  '), columns)));
      }
      screen.paint(frame);
    };

    const screen = openPickerScreen(terminal, onKeys, () => { if (!done) render(); });
    ranker.add(tools.map(tool => tool.name));
    render();
  });
}

const HINTS = ['Select [↑↓]', 'Run [Enter]'];

/** The `--list` tags, and for a project Tool whether its file is approved. */
function tags(tool: ToolListEntry, listing: ToolListResponse): string[] {
  return [...toolTags(tool), ...(tool.scope === 'project' ? [approvalTag(listing.project?.approved === true)] : [])];
}

const GAP: Cell = { text: '  ', style: '', width: 2 };
const SHADOWED = textCells('[shadowed]', [], '[shadowed]'.length);
