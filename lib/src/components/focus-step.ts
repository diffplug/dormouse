/**
 * Move DOM focus within an ordered candidate list: step from the currently
 * focused entry by `delta`, wrapping at both ends. When focus is outside the
 * list, seed at the first entry for a forward step and the last for a backward
 * one. Shared by the popover/modal focus traps and the terminal context detail
 * (Tab cycling) and the Workspace tab menu (arrow roving) so the wrap
 * arithmetic exists once.
 */
export function stepFocus(items: HTMLElement[], delta: number): void {
  if (items.length === 0) return;
  const currentIndex = items.findIndex((item) => item === document.activeElement);
  const nextIndex = currentIndex === -1
    ? (delta > 0 ? 0 : items.length - 1)
    : (currentIndex + delta + items.length) % items.length;
  items[nextIndex]?.focus();
}

/**
 * A bare digit presses the row among `rows` whose `aria-keyshortcuts` names it
 * (`holdKeyPress`). Returns whether the key was a bare digit, which the caller
 * consumes either way. Used by every numbered menu (`useAnchoredMenu`).
 */
export function pickByDigit(event: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, rows: HTMLElement[]): boolean {
  if (!/^[0-9]$/.test(event.key) || event.metaKey || event.ctrlKey || event.altKey) return false;
  const row = rows.find((row) => row.getAttribute('aria-keyshortcuts') === event.key);
  if (row) holdKeyPress(row, event.code);
  return true;
}

/** Whether `control` ignores a press: disabled, natively or by `aria-disabled`. */
export const pressInactive = (control: HTMLElement) => (control as HTMLButtonElement).disabled === true || control.getAttribute('aria-disabled') === 'true';

let held: { control: HTMLElement; code: string } | undefined;

function release(act: boolean): void {
  if (!held) return;
  const { control } = held;
  held = undefined;
  control.removeAttribute('data-key-pressed');
  if (act && control.isConnected && !pressInactive(control)) control.click();
}

/** Holds `control` down for the key `code` (`data-key-pressed`, which `PRESS_SHRINK_CLASS`
 *  sinks) and clicks it on that key's release, as a pointer's press acts on release, so the
 *  choice shows before it acts. Its repeats are swallowed; another key pressed first acts it at
 *  once, so rolled keys act in order; Escape, consumed, or the window losing focus lets it go
 *  without acting. A key with no code (a virtual keyboard's) acts at once: its release could not
 *  be told from another's. Every keyed choice presses through this. */
export function holdKeyPress(control: HTMLElement, code: string): void {
  release(true);
  if (pressInactive(control)) return;
  held = { control, code };
  if (!code) return release(true);
  control.setAttribute('data-key-pressed', '');
}

if (typeof window !== 'undefined') {
  // Added as this module loads, ahead of every dialog's and Wall's capture
  // listener, so Escape drops a press before any of them closes a dialog for it.
  window.addEventListener('keydown', (event) => {
    if (!held) return;
    if (event.code === held.code || event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') release(false);
      return;
    }
    release(true);
  }, true);
  // Plain stopPropagation, as the Wall's own: the release never reaches what
  // the click focused (a terminal reports releases), while other window
  // listeners still see it. A chord's modifier releases it too: macOS never
  // reports the release of a key pressed under Cmd.
  window.addEventListener('keyup', (event) => {
    if (!held) return;
    if (event.code === held.code) event.stopPropagation();
    else if (event.key !== 'Meta' && event.key !== 'Control') return;
    release(true);
  }, true);
  window.addEventListener('blur', () => release(false));
}
