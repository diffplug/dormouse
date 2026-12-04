import { loadJson, saveJson } from './local-json-store';

/**
 * Settings → General → Terminal font. A null field follows the host's
 * editor font (`getHostTerminalFont`). App-wide like every Standalone setting: every
 * window shares one origin, so `localStorage` holds one value and its
 * `storage` event tells the other windows when one changes it.
 */
export interface TerminalFontSetting {
  family: string | null;
  size: number | null;
}

export const TERMINAL_FONT_SIZE_MIN = 6;
export const TERMINAL_FONT_SIZE_MAX = 48;

const KEY = 'dormouse:terminal-font';
const DEFAULT: TerminalFontSetting = { family: null, size: null };

export function clampTerminalFontSize(px: number): number {
  return Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(px)));
}

function normalize(value: unknown): TerminalFontSetting {
  if (typeof value !== 'object' || value === null) return DEFAULT;
  const { family, size } = value as Record<string, unknown>;
  return {
    family: typeof family === 'string' && family.trim() ? family.trim() : null,
    size: typeof size === 'number' && Number.isFinite(size) ? clampTerminalFontSize(size) : null,
  };
}

const listeners = new Set<() => void>();
let setting = normalize(loadJson<unknown, null>(KEY, null));

export function getTerminalFontSetting(): TerminalFontSetting {
  return setting;
}

export function updateTerminalFontSetting(patch: Partial<TerminalFontSetting>): void {
  const next = normalize({ ...setting, ...patch });
  if (next.family === setting.family && next.size === setting.size) return;
  setting = next;
  saveJson(KEY, setting);
  for (const listener of listeners) listener();
}

export function subscribeToTerminalFontSetting(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Another window changed it.
globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key !== KEY) return;
  const next = normalize(loadJson<unknown, null>(KEY, null));
  if (next.family === setting.family && next.size === setting.size) return;
  setting = next;
  for (const listener of listeners) listener();
});

/** @internal */
export function _resetTerminalFontSettingForTesting(): void {
  setting = DEFAULT;
}
