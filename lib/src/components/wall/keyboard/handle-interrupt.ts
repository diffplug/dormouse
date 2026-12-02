import type { WallKeyboardCtx } from './types';

const MODIFIER_KEYS = ['Shift', 'Meta', 'Control', 'Alt'];

/** Plain `Ctrl+C`, matched by physical key so non-Latin layouts work. Shift is
 *  excluded: `Ctrl+Shift+C` is Copy by convention, and Dormouse's own copy chord
 *  off macOS. */
export function isInterruptChord(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyC';
}

/** The interrupt gesture's command-mode presses (`docs/specs/layout.md` ->
 *  "Interrupt gesture"). Each `Ctrl+C` on a selected pane charges it; on a Door
 *  or Workspace chrome it is consumed and does nothing. Any other key but a bare
 *  modifier (the `Ctrl` of the next press) drops the charge and passes on. */
export function handleInterrupt(e: KeyboardEvent, ctx: WallKeyboardCtx): boolean {
  if (!isInterruptChord(e)) {
    if (!MODIFIER_KEYS.includes(e.key)) ctx.clearInterrupt();
    return false;
  }
  e.preventDefault();
  e.stopPropagation();
  const sid = ctx.selectedIdRef.current;
  if (sid && ctx.selectedTypeRef.current === 'pane') ctx.pressInterrupt(sid);
  return true;
}
