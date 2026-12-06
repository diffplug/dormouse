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
 * A bare digit clicks the row among `rows` whose `aria-keyshortcuts` names it;
 * a row that is `aria-disabled` ignores its own click. Returns whether the key
 * was a bare digit, which the caller consumes either way. Shared by every numbered
 * menu (`useAnchoredMenu`) and choice row (`ChoiceRow`).
 */
export function pickByDigit(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, rows: HTMLElement[]): boolean {
  if (!/^[0-9]$/.test(event.key) || event.metaKey || event.ctrlKey || event.altKey) return false;
  rows.find((row) => row.getAttribute('aria-keyshortcuts') === event.key)?.click();
  return true;
}
