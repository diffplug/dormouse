import { describe, expect, it } from 'vitest';
import { vsixThemes } from './openvsx';

const encode = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

/** A VSIX's entries: its manifest contributing `themes`, plus each file at `extension/<path>`. */
function vsix(themes: unknown[], files: Record<string, unknown>): Record<string, Uint8Array> {
  const entries: Record<string, Uint8Array> = { 'extension/package.json': encode({ contributes: { themes } }) };
  for (const [path, value] of Object.entries(files)) entries[`extension/${path}`] = encode(value);
  return entries;
}

async function themesOf(entries: Record<string, Uint8Array>) {
  return (await vsixThemes(entries, 'ns', 'ext', { kind: 'bundled' })).themes;
}

describe('vsixThemes', () => {
  // VS Code builds a theme file on the one its `include` names, the child's colors winning.
  it('takes the colors of the files a theme includes, relative to it', async () => {
    const [theme] = await themesOf(vsix([{ label: 'Child', uiTheme: 'vs-dark', path: './themes/child.json' }], {
      'themes/child.json': '// JSONC\n{ "include": "../base/mid.json", "colors": { "focusBorder": "#ff0000" } }',
      'base/mid.json': { include: './root.json', colors: { 'sideBar.background': '#222222', focusBorder: '#00ff00' } },
      'base/root.json': { colors: { 'editor.background': '#111111', 'sideBar.background': '#333333' } },
    }));
    expect(theme.swatch).toBe('#111111');
    expect(theme.accent).toBe('#ff0000');
    expect(theme.vars['--vscode-sideBar-background']).toBe('#222222');
    expect(theme.vars['--vscode-editor-background']).toBe('#111111');
  });

  it('stops at an include cycle or a missing include', async () => {
    const [cycle, missing] = await themesOf(vsix([
      { label: 'Cycle', uiTheme: 'vs-dark', path: './a.json' },
      { label: 'Missing', uiTheme: 'vs-dark', path: './m.json' },
    ], {
      'a.json': { include: './b.json', colors: { focusBorder: '#aaaaaa' } },
      'b.json': { include: './a.json', colors: { 'editor.background': '#bbbbbb' } },
      'm.json': { include: './nowhere.json', colors: { focusBorder: '#cccccc' } },
    }));
    expect([cycle.accent, cycle.swatch]).toEqual(['#aaaaaa', '#bbbbbb']);
    expect(missing.accent).toBe('#cccccc');
  });

  // A theme file's own `type` is `light` or `dark`, not a manifest's `vs`.
  it('reads a light theme file with no uiTheme as light', async () => {
    const [theme] = await themesOf(vsix([{ label: 'Light', path: './l.json' }], { 'l.json': { type: 'light', colors: {} } }));
    expect(theme.type).toBe('light');
  });
});
