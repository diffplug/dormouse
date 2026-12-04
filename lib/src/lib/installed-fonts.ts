/**
 * Which monospace fonts this machine can render, for the terminal font picker.
 * A page cannot list installed fonts (the Local Font Access API prompts, and
 * only Chromium has it), so this checks a known list: a family is installed
 * when text set in it, with a generic fallback behind, measures differently
 * from the fallback alone under at least one of three fallbacks.
 */

/** Common coding fonts across macOS, Windows, and Linux, then popular
 *  downloads and their Nerd Font builds. */
const KNOWN_MONOSPACE_FONTS = [
  'SF Mono', 'Menlo', 'Monaco', 'Andale Mono', 'PT Mono', 'Courier New',
  'Consolas', 'Cascadia Code', 'Cascadia Mono', 'Lucida Console',
  'DejaVu Sans Mono', 'Liberation Mono', 'Ubuntu Mono', 'Noto Sans Mono',
  'Fira Code', 'Fira Mono', 'JetBrains Mono', 'Source Code Pro', 'Hack', 'Iosevka',
  'IBM Plex Mono', 'Roboto Mono', 'Inconsolata', 'Victor Mono', 'Monaspace Neon',
  'Monaspace Argon', 'Commit Mono', 'Geist Mono', 'Berkeley Mono', 'Input Mono',
  'Operator Mono', 'Maple Mono', 'Intel One Mono', 'MesloLGS NF', 'MesloLGM Nerd Font',
  'FiraCode Nerd Font', 'JetBrainsMono Nerd Font', 'Hack Nerd Font',
];

const GENERIC_FAMILIES = new Set([
  'monospace', 'ui-monospace', 'serif', 'sans-serif', 'system-ui', 'cursive', 'fantasy',
]);

const FALLBACKS = ['monospace', 'sans-serif', 'serif'];
const SAMPLE = 'mmmmmmmmmmlli1WQ@#';

/** A CSS font stack: `family`, quoted, with `fallback` behind it. */
export function fontStack(family: string, fallback: string): string {
  return `${JSON.stringify(family)}, ${fallback}`;
}

/** Unquoted family names of a CSS `font-family` list. */
export function splitFontFamilies(list: string): string[] {
  return list.split(',').map((name) => name.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

let context: CanvasRenderingContext2D | null | undefined;
let fallbackWidths: number[] | undefined;
const checked = new Map<string, boolean>();

function measure(font: string): number {
  context!.font = `72px ${font}`;
  return context!.measureText(SAMPLE).width;
}

/** True when this page can render `family`; a generic family always can.
 *  Without a canvas (tests, SSR) every family counts as installed. */
export function isFontInstalled(family: string): boolean {
  if (GENERIC_FAMILIES.has(family)) return true;
  context ??= globalThis.document?.createElement('canvas').getContext('2d') ?? null;
  if (!context) return true;
  let installed = checked.get(family);
  if (installed === undefined) {
    fallbackWidths ??= FALLBACKS.map(measure);
    installed = FALLBACKS.some((fallback, i) => measure(fontStack(family, fallback)) !== fallbackWidths![i]);
    checked.set(family, installed);
  }
  return installed;
}

/** The known monospace fonts this machine has, in list order. */
export function installedMonospaceFonts(): string[] {
  return KNOWN_MONOSPACE_FONTS.filter(isFontInstalled);
}
