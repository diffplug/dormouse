/** The sidebar chord's modifier: `meta` (`⌘`) on macOS, `ctrl` elsewhere. */
export type SidebarChordModifier = 'meta' | 'ctrl';

/**
 * Whether `e` is the sidebar chord: `modifier` alone, never with the other, Alt
 * or Shift, and B by `key`, or on a non-Latin layout by `code` — the chord
 * `hasPrimaryModifier` and `letterOf` read.
 *
 * The iframe shim embeds this function's source (iframe-proxy-rewrite.ts), so it
 * must stay self-contained: no imports, no module-scope references, no syntax a
 * bundler lowers to a helper, no inner named functions.
 */
export function isSidebarChord(
  e: { key: string; code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  modifier: SidebarChordModifier,
): boolean {
  const meta = modifier === 'meta';
  if (e.altKey || e.shiftKey || !e.metaKey !== !meta || !e.ctrlKey === !meta) return false;
  return /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === 'b' : e.code === 'KeyB';
}
