import { IS_MAC } from '../../../lib/platform';

/** Copy/cut chord: `⌘` on macOS, `Ctrl` elsewhere. macOS keeps the clean
 *  separation where `Ctrl+C` stays the running program's interrupt
 *  (`docs/specs/mouse-and-clipboard.md` §4.3). */
export function hasCopyModifier(e: KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey : e.ctrlKey;
}

/** The platform's command modifier alone: `⌘` on macOS, `Ctrl` elsewhere,
 *  never both, so a Mac's `Ctrl` chords stay the program's keys. */
export function hasPrimaryModifier(e: { ctrlKey: boolean; metaKey: boolean }, mac = IS_MAC): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** The copy chord: `c` with the copy modifier, Shift or not. */
export function isCopyChord(e: KeyboardEvent): boolean {
  return hasCopyModifier(e) && e.key.toLowerCase() === 'c';
}

/** The copy chord as hints spell it. */
export const COPY_CHORD_LABEL = IS_MAC ? 'Cmd+C' : 'Ctrl+C';

/** A bare modifier press, such as the `Ctrl` of a coming chord. */
export function isBareModifierKey(e: KeyboardEvent): boolean {
  return ['Shift', 'Meta', 'Control', 'Alt'].includes(e.key);
}

/** Paste chord: either modifier on every platform, matching VS Code's terminal
 *  and the muscle memory of users coming from Linux/Windows (§8.2). */
export function hasPasteModifier(e: KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey;
}
