import { IS_MAC, IS_WINDOWS } from './platform';
import { loadJson, saveJson } from './local-json-store';
import { MODIFIER_CODES, normalizeLeaderGesture, type LeaderGesture, type ModifierCode } from './dual-tap';

/** Settings → General: the platform default, or the user's own two keys. */
export interface CommandModeGestureSetting {
  useDefault: boolean;
  custom: LeaderGesture;
}

/** LCmd → RCmd on macOS; LAlt → RAlt (AltGr on layouts with one) elsewhere. */
export function defaultLeaderGesture(mac = IS_MAC): LeaderGesture {
  return mac ? { first: 'MetaLeft', second: 'MetaRight' } : { first: 'AltLeft', second: 'AltRight' };
}

/** `value` as a setting whose custom gesture is valid, or null. */
function normalizeSetting(value: unknown): CommandModeGestureSetting | null {
  const s = value as Partial<CommandModeGestureSetting> | null;
  const custom = s && typeof s.useDefault === 'boolean' ? normalizeLeaderGesture(s.custom, MODIFIER_CODES) : null;
  return custom && { useDefault: s!.useDefault!, custom };
}
const isSetting = (value: unknown): value is CommandModeGestureSetting => normalizeSetting(value) !== null;

const NAME: Record<string, string> = {
  Meta: IS_MAC ? 'Cmd' : IS_WINDOWS ? 'Win' : 'Super',
  Alt: IS_MAC ? 'Option' : 'Alt',
  Control: 'Ctrl',
  Shift: 'Shift',
};
function split(code: ModifierCode): { kind: string; side: 'Left' | 'Right' } {
  const side = code.endsWith('Left') ? 'Left' : 'Right';
  return { kind: code.slice(0, -side.length), side };
}

/** "Left Alt", "Right Cmd": a key in a picker. */
export function modifierLabel(code: ModifierCode): string {
  const { kind, side } = split(code);
  return code === 'AltRight' && !IS_MAC ? 'Right Alt / AltGr' : `${side} ${NAME[kind]}`;
}

/** "LAlt → RAlt": a gesture in running text. */
export function formatLeaderGesture(g: LeaderGesture): string {
  const short = (code: ModifierCode) => {
    const { kind, side } = split(code);
    return `${side[0]}${kind === 'Alt' && IS_MAC ? 'Opt' : NAME[kind]}`;
  };
  return `${short(g.first)} → ${short(g.second)}`;
}

const KEY = 'dormouse.commandModeGesture';
const listeners = new Set<() => void>();
const fallback = (): CommandModeGestureSetting => ({ useDefault: true, custom: defaultLeaderGesture() });
let setting = loadJson(KEY, fallback(), isSetting);
let gesture = setting.useDefault ? defaultLeaderGesture() : setting.custom;

function adopt(next: CommandModeGestureSetting): void {
  setting = next;
  gesture = next.useDefault ? defaultLeaderGesture() : next.custom;
  for (const listener of listeners) listener();
}

export function getCommandModeGestureSetting(): CommandModeGestureSetting {
  return setting;
}

/** The gesture in effect; the same object until the setting changes. */
export function getLeaderGesture(): LeaderGesture {
  return gesture;
}

/** Ignores a custom gesture that is not two different modifier keys. */
export function setCommandModeGestureSetting(value: CommandModeGestureSetting): void {
  const next = normalizeSetting(value);
  if (!next) return;
  saveJson(KEY, next);
  adopt(next);
}

export function subscribeToCommandModeGesture(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Another window changed it.
globalThis.addEventListener?.('storage', (event: StorageEvent) => {
  if (event.key === KEY) adopt(loadJson(KEY, fallback(), isSetting));
});

/** @internal */
export function _resetCommandModeGestureForTesting(): void {
  adopt(fallback());
}
