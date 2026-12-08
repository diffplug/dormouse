import type { WallKeyboardCtx } from './types';

/** Plain `Ctrl+C`, matched by physical key so non-Latin layouts work. Shift is
 *  excluded: `Ctrl+Shift+C` is Copy by convention, and Dormouse's own copy chord
 *  off macOS. */
export function isInterruptChord(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === 'KeyC';
}

/** The interrupt gesture's command-mode presses (`docs/specs/layout.md` ->
 *  "Interrupt gesture"): each `Ctrl+C` on a selected pane charges it; on a Door
 *  or Workspace chrome it is consumed and does nothing. */
export function handleInterrupt(e: KeyboardEvent, ctx: WallKeyboardCtx): boolean {
  if (!isInterruptChord(e)) return false;
  e.preventDefault();
  e.stopPropagation();
  const sid = ctx.selectedIdRef.current;
  if (sid && ctx.selectedTypeRef.current === 'pane') ctx.pressInterrupt(sid);
  return true;
}
