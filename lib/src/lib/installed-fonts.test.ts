// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

/** A canvas whose text measures wider only in the given families. */
function fakeCanvas(installed: string[]) {
  const context = {
    font: '',
    measureText() {
      const first = this.font.replace(/^72px /, '').split(',')[0]!.replace(/"/g, '');
      return { width: installed.includes(first) ? 200 : 100 };
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
}

describe('installedMonospaceFonts', () => {
  it('keeps the known fonts whose text measures unlike the fallbacks', async () => {
    fakeCanvas(['Menlo', 'Fira Code']);
    const { installedMonospaceFonts, isFontInstalled } = await import('./installed-fonts');
    expect(installedMonospaceFonts()).toEqual(['Menlo', 'Fira Code']);
    expect(isFontInstalled('monospace')).toBe(true);
    expect(isFontInstalled('Not A Font')).toBe(false);
  });
});

describe('splitFontFamilies', () => {
  it('unquotes each family of a CSS list', async () => {
    const { splitFontFamilies } = await import('./installed-fonts');
    expect(splitFontFamilies(`'SF Mono', "Fira Code" , monospace`)).toEqual(['SF Mono', 'Fira Code', 'monospace']);
  });
});
