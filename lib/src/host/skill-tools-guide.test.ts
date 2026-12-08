import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseToolSaveReply } from '@dor-tools/api/osc';
import { createToolMessageSplitter } from '../lib/tool-message-splitter';
import type { ToolEvent } from '../lib/tool-events';
import { ToolRunKeys } from '../lib/tool-run-keys';
import { parseToolFile } from './tool-registry';

/** `dor skill tools`: what it tells a Tool author to type must be what the
 *  host accepts, so the guide cannot drift from the parsers. */
const guide = readFileSync(new URL('../../../dor/skill-tools.md', import.meta.url), 'utf8');
const PORT = 5173;

/** Every `printf '<format>' <args> > /dev/tty` in the guide, as the bytes
 *  `printf` writes with `values` for its arguments. Only the escapes the guide
 *  uses are known, so a new one fails here rather than passing untested. */
function printed(values: Record<string, string>): string[] {
  return [...guide.matchAll(/printf '([^']*)'((?: "\$[A-Z_]+")*) > \/dev\/tty/g)].map(([, format, args]) => {
    const queue = [...args.matchAll(/\$([A-Z_]+)/g)].map(([, name]) => values[name]);
    const bytes = format.replace(/\\033|\\\\|%s/g, escape => ({ '\\033': '\x1b', '\\\\': '\\' })[escape] ?? queue.shift()!);
    if (bytes.replaceAll('\x1b\\', '').includes('\\') || bytes.includes('%') || queue.length) throw new Error(`unknown printf form in ${format}`);
    return bytes;
  });
}

/** The verb and JSON object the bytes carry, read without the host's parser. */
function sent(bytes: string): { verb: string; payload: Record<string, unknown> } {
  const match = /^\x1b\]367;(\w+);(.*);[^;]*\x1b\\$/s.exec(bytes);
  if (!match) throw new Error(`not one OSC 367 sequence: ${JSON.stringify(bytes)}`);
  return { verb: match[1], payload: JSON.parse(match[2]) as Record<string, unknown> };
}

describe('the OSC 367 sequences dor skill tools prints', () => {
  const examples = printed({ PORT: String(PORT), TOKEN: 'token', DOR_TOOL_KEY: 'KEY' });

  it('names one of each verb', () => {
    expect(new Set(examples.map(bytes => sent(bytes).verb))).toEqual(new Set(['serve', 'state', 'open', 'dehydrate']));
  });

  it.each(examples)('the PTY owner takes %j whole, under the run\'s key', example => {
    const { verb, payload } = sent(example);
    const events: ToolEvent[] = [];
    const runKeys = new ToolRunKeys(event => events.push(event));
    const bytes = example.replace(';KEY\x1b\\', `;${runKeys.redeem(runKeys.mint('tool'))}\x1b\\`);
    events.length = 0;
    const parts = createToolMessageSplitter()(`before${bytes}after`);
    expect(parts.filter(part => typeof part === 'string').join('')).toBe('beforeafter');
    for (const part of parts) if (typeof part !== 'string') runKeys.message(part.tool);
    expect(events).toHaveLength(1);
    const [event] = events;
    switch (verb) {
      case 'serve':
        expect(event).toMatchObject({ kind: 'toolAnnounce', announce: { port: PORT, dehydrate: payload.dehydrate === true } });
        // An invalid path or save path is dropped, not refused: check each survived.
        expect(event.kind === 'toolAnnounce' ? event.announce.path : null).toBe(payload.path);
        expect(event.kind === 'toolAnnounce' ? event.announce.save : null).toBe(payload.save);
        break;
      case 'state':
        expect(event).toEqual({ kind: 'toolState', state: { dirty: payload.dirty } });
        break;
      case 'open':
        expect(event).toEqual({ kind: 'toolOpen', open: { path: payload.path, place: payload.place ?? 'new', trusted: payload.trusted === true } });
        break;
      case 'dehydrate':
        expect(event).toEqual({ kind: 'toolDehydrate', dehydrate: payload.state === undefined ? {} : { state: JSON.stringify(payload.state) } });
        break;
      default:
        throw new Error(`unexpected verb ${verb}`);
    }
  });
});

describe('the save replies dor skill tools shows', () => {
  it('are replies the host reads: one saved, one not', () => {
    const replies = [...guide.matchAll(/`(\{"v":1,"dirty":[^`]*\})`/g)].map(([, body]) => parseToolSaveReply(body));
    expect(replies).toEqual([{ dirty: false }, { dirty: true, error: 'Disk full' }]);
  });
});

describe('the dormouse.yml examples dor skill tools prints', () => {
  const examples = [...guide.matchAll(/```yaml\n(.*?)```/gs)].map(([, text]) => text);

  it('has both the declaration and the import', () => {
    expect(examples).toHaveLength(2);
  });

  it.each(examples)('parses as a user file without warnings: %s', text => {
    const file = parseToolFile(text, { path: '/home/me/.config/dormouse/dormouse.yml', dir: '/home/me/.config/dormouse', scope: 'user' });
    expect(file.warnings).toEqual([]);
    expect(file.names).toHaveLength(1);
    const [name] = file.names;
    // One line: a note about the example placed above the entry would become part of what `dor tool --list` prints.
    expect(file.tools.get(name)?.description ?? file.imports.get(name)?.description).toMatch(/^[^\n]+$/);
  });
});
