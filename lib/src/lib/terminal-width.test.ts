// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import { displayWidth } from 'dor/commands/picker-core';

// `dor`'s pickers and the website's terminal programs lay text out with
// `displayWidth`; it must agree with the terminal they draw in.
const SAMPLES = [
  'plain', '→—①ｱ', '中文', '한', 'Ａ', 'é', 'é', 'x‍y',
  '✅', '⌚', '🔌', '🌀', '🀄', '🖥', '🖥️', '🌡', '🌡️', '⚠', '⚠️', '❤', '❤️', '☺', '☺️',
  '👍🏽', '👨‍👩‍👧', '🇺🇸', '#️⃣',
];

it.each(SAMPLES)('measures %j as xterm.js with UnicodeGraphemesAddon lays it out', async (text) => {
  const terminal = new Terminal({ cols: 80, rows: 2, allowProposedApi: true });
  terminal.loadAddon(new UnicodeGraphemesAddon());
  try {
    await new Promise<void>(resolve => terminal.write(text, resolve));
    expect(displayWidth(text)).toBe(terminal.buffer.active.cursorX);
  } finally { terminal.dispose(); }
});
