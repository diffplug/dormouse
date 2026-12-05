import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseToolMessage, parseToolSaveReply } from '@dor-tools/api/protocol';
import { parseToolFile } from './tool-registry';

/** `dor skill tools`: what it tells a Tool author to send must be what the
 *  host accepts, so the guide cannot drift from the parser. */
const guide = readFileSync(new URL('../../../dor/skill-tools.md', import.meta.url), 'utf8');
const VARS: Record<string, string> = { PORT: '5173', TOKEN: 'k3J9x0' };

/** The guide's `run`, as the shell expands it for process 4242 started at second 1733400000. */
const run = /^run=(.*)$/m.exec(guide)?.[1]?.replace('$$', '4242').replace('$(date +%s)', '1733400000');

/** The guide's `tell` helper, as the shell expands it: `$1` inside the
 *  message it hands `$DOR_TOOL_RELAY`. */
const tell = /^tell\(\) \{ "\$DOR_TOOL_RELAY" "(.*)"; \}$/m.exec(guide)?.[1];

/** Every `tell <argument>` line, its argument expanded as `sh` would: single-quoted
 *  text kept as written, and `"$NAME"` replaced. Anything else fails here. */
const sent = [...guide.matchAll(/^tell ((?:'[^']*'|"\$\w+")+)$/gm)].map(([, argument]) => {
  const one = [...argument.matchAll(/'([^']*)'|"\$(\w+)"/g)].map(([, text, name]) => text ?? VARS[name]).join('');
  return tell!.replace(/\\"/g, '"').replace('$run', run!).replace('$1', one);
});

describe('the messages dor skill tools sends', () => {
  it('defines `tell` and names one of each verb', () => {
    expect(tell).toBeDefined();
    // Process id and start second: a reused process id alone would name a retired run.
    expect(run).toBe('4242-1733400000');
    expect(new Set(sent.map(message => JSON.parse(message).verb))).toEqual(new Set(['serve', 'state', 'open', 'dehydrate']));
  });

  it.each(sent)('the host accepts %s whole, for the script\'s run', message => {
    const params = JSON.parse(message) as Record<string, unknown>;
    const parsed = parseToolMessage(params);
    expect(parsed).toMatchObject({ run, verb: params.verb });
    switch (parsed?.verb) {
      case 'serve':
        expect(parsed.announce).toMatchObject({ port: Number(VARS.PORT), dehydrate: params.dehydrate === true });
        // An invalid path or save path is dropped, not refused: check each survived.
        expect(parsed.announce.path).toBe(params.path);
        expect(parsed.announce.save).toBe(params.save);
        break;
      case 'state':
        expect(parsed.state).toEqual({ dirty: params.dirty });
        break;
      case 'open':
        expect(parsed.open).toEqual({ path: params.path, place: params.place ?? 'new', trusted: params.trusted === true });
        break;
      case 'dehydrate':
        expect(parsed.dehydrate).toEqual(params.state === undefined ? {} : { state: JSON.stringify(params.state) });
        break;
      default:
        throw new Error(`not a message: ${message}`);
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
