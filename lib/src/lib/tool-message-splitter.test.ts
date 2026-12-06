import { describe, expect, it } from 'vitest';
import { createToolMessageSplitter, TOOL_MESSAGE_HOLD_LIMIT, type SplitPart } from './tool-message-splitter';

/** `reads` through one splitter: the output joined, and the messages in order. */
function split(...reads: string[]): { output: string; tools: string[]; parts: SplitPart[] } {
  const splitter = createToolMessageSplitter();
  const parts = reads.flatMap(splitter);
  return {
    output: parts.filter((part) => typeof part === 'string').join(''),
    tools: parts.flatMap((part) => (typeof part === 'string' ? [] : [part.tool])),
    parts,
  };
}

const MESSAGE = '\x1b]367;state;{"v":1,"dirty":true};KEY\x07';

describe('createToolMessageSplitter', () => {
  it('takes each OSC 367 out of the output, in order with it', () => {
    expect(split(`a${MESSAGE}b\x1b]367;open;{};K\x1b\\c`).parts).toEqual([
      'a', { tool: 'state;{"v":1,"dirty":true};KEY' }, 'b', { tool: 'open;{};K' }, 'c',
    ]);
    // C1 introducer and terminator.
    expect(split('a\x9d367;x;K\x9cb')).toMatchObject({ output: 'ab', tools: ['x;K'] });
  });

  it('finds a message split anywhere across reads, and leaves no byte of it in the output', () => {
    const stream = `before \x1b[31mred\x1b]0;title\x07${MESSAGE}after\x1b]367;x;K\x1b\\end`;
    for (let cut = 0; cut <= stream.length; cut++) {
      for (let cut2 = cut; cut2 <= stream.length; cut2 += 7) {
        const result = split(stream.slice(0, cut), stream.slice(cut, cut2), stream.slice(cut2));
        expect(result.output, `${cut},${cut2}`).toBe('before \x1b[31mred\x1b]0;title\x07afterend');
        expect(result.tools).toEqual(['state;{"v":1,"dirty":true};KEY', 'x;K']);
      }
    }
    const byChar = split(...stream);
    expect(byChar.output).toBe('before \x1b[31mred\x1b]0;title\x07afterend');
    expect(byChar.tools).toHaveLength(2);
  });

  it('passes another string control through whole', () => {
    for (const other of ['\x1bP1;2q#0;2;0;0;0\x07!\x1b\\', '\x1b]3670;x\x07', '\x1b]36;x\x07', '\x1b]0;367;x;K\x07', '\x1b_G;367;x\x9c']) {
      const result = split(`a${other}b`);
      expect(result.output, JSON.stringify(other)).toBe(`a${other}b`);
      expect(result.tools).toEqual([]);
    }
  });

  it('reads an OSC 367 wherever xterm.js does: a padded id, and an introducer that cancels another string control, whose CAN it leaves', () => {
    expect(split('a\x1b]0367;x;K\x07b')).toMatchObject({ output: 'ab', tools: ['x;K'] });
    expect(split('a\x1b]00', '36', '7;x;K\x07b')).toMatchObject({ output: 'ab', tools: ['x;K'] });
    for (const [other, left] of [
      ['\x1bPq\x1b]367;x;K\x07!', '\x1bPq\x18!'],
      ['\x1bP1;2q#0;2\x9d367;x;K\x07!\x1b\\', '\x1bP1;2q#0;2\x18!\x1b\\'],
      ['\x1b]8;;http://x/\x9d367;x;K\x07', '\x1b]8;;http://x/\x18'],
      ['\x1b_G\x9d367;x;K\x07\x9c', '\x1b_G\x18\x9c'],
    ]) {
      for (let cut = 0; cut <= other.length; cut++) {
        expect(split(`a${other.slice(0, cut)}`, `${other.slice(cut)}b`), `${JSON.stringify(other)} at ${cut}`).toMatchObject({ output: `a${left}b`, tools: ['x;K'] });
      }
    }
  });

  it('ends a string control at a C1 control, as xterm.js does, leaving that control in the output', () => {
    expect(split('a\x1b]367;x;K\x85b')).toMatchObject({ output: 'a\x85b', tools: [] });
    expect(split('a\x1b]0;ti\x85tle\x07b')).toMatchObject({ output: 'a\x1b]0;ti\x85tle\x07b', tools: [] });
    expect(split('a\x1b]0;ti\x85\x1b]367;x;K\x07b')).toMatchObject({ output: 'a\x1b]0;ti\x85b', tools: ['x;K'] });
  });

  it('drops a cancelled or empty OSC 367 without a message', () => {
    expect(split(`a\x1b]367;state;{}\x18b`)).toMatchObject({ output: 'ab', tools: [] });
    expect(split(`a\x1b]367;state;{}\x1b[31mb`)).toMatchObject({ output: 'a\x1b[31mb', tools: [] });
    expect(split('a\x1b]367\x07b')).toMatchObject({ output: 'ab', tools: [] });
  });

  it('discards an OSC 367 past the hold limit through its end, and reads on', () => {
    const long = 'x'.repeat(TOOL_MESSAGE_HOLD_LIMIT);
    expect(split('a\x1b]367;', long, long, ';K\x1b', '\\b', MESSAGE)).toMatchObject({ output: 'ab', tools: ['state;{"v":1,"dirty":true};KEY'] });
  });

  it('holds a trailing ESC only until the next read', () => {
    const splitter = createToolMessageSplitter();
    expect(splitter('a\x1b')).toEqual(['a']);
    expect(splitter('[0mb')).toEqual(['\x1b[0mb']);
  });
});
