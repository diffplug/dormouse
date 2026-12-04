import { isFontInstalled, splitFontFamilies } from './installed-fonts';
import { loadJson, saveJson } from './local-json-store';

/**
 * Settings → General → Terminal font. A null field follows the host's editor
 * font (`getHostTerminalFont`); setting the host's own value stores null, so
 * the field keeps following it. App-wide like every Standalone setting: every
 * window shares one origin, so `localStorage` holds one value and its
 * `storage` event tells the other windows when one changes it.
 */
export interface TerminalFontSetting {
  family: string | null;
  size: number | null;
}

const KEY = 'dormouse:terminal-font';
const DEFAULT: TerminalFontSetting = { family: null, size: null };
export const TERMINAL_FONT_SIZE_MIN = 6;
export const TERMINAL_FONT_SIZE_MAX = 48;
const FALLBACK_FONT_FAMILY = "'SF Mono', Menlo, Monaco, monospace";

/** The host's editor font, for a field the Settings dialog left empty: VS
 *  Code's own, elsewhere `HOST_TYPOGRAPHY_VARS` in `themes/apply.ts`, which no
 *  theme overrides. */
export function getHostTerminalFont(): { family: string; size: number } {
  const styles = getComputedStyle(document.body);
  return {
    family: styles.getPropertyValue('--vscode-editor-font-family').trim() || FALLBACK_FONT_FAMILY,
    size: parseInt(styles.getPropertyValue('--vscode-editor-font-size'), 10) || 12,
  };
}

/** The family the host's stack lands on here, not its first name: 'SF Mono'
 *  leads the default stack but only Apple's own apps can always use it. */
export function hostFamilyName(): string {
  return splitFontFamilies(getHostTerminalFont().family).find(isFontInstalled) ?? 'monospace';
}

function normalize(value: unknown): TerminalFontSetting {
  if (typeof value !== 'object' || value === null) return DEFAULT;
  const { family, size } = value as Record<string, unknown>;
  return {
    family: typeof family === 'string' && family.trim() ? family.trim() : null,
    size: typeof size === 'number' && Number.isFinite(size) ? Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(size))) : null,
  };
}

const load = () => normalize(loadJson<unknown, null>(KEY, null));
const listeners = new Set<() => void>();
let setting = load();

/** Whether `next` differed, and so was taken and announced. */
function adopt(next: TerminalFontSetting): boolean {
  if (next.family === setting.family && next.size === setting.size) return false;
  setting = next;
  for (const listener of listeners) listener();
  return true;
}

export function getTerminalFontSetting(): TerminalFontSetting {
  return setting;
}

export function updateTerminalFontSetting(patch: Partial<TerminalFontSetting>): void {
  const next = normalize({ ...setting, ...patch });
  if (next.size === getHostTerminalFont().size) next.size = null;
  if (next.family === hostFamilyName()) next.family = null;
  if (adopt(next)) saveJson(KEY, setting);
}

export function subscribeToTerminalFontSetting(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Another window changed it.
globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key === KEY) adopt(load());
});

/** @internal */
export function _resetTerminalFontSettingForTesting(): void {
  setting = DEFAULT;
}
