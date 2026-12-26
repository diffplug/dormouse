import { writeTextToClipboard } from '../../../lib/clipboard-write';
import { isCopyChord } from './chords';

/** Diagnostic DOM selection belongs to context chrome, never its terminal;
 * copy it explicitly rather than rely on a host's native chord. */
export function handleContextCopy(event: KeyboardEvent): boolean {
  if (!isCopyChord(event) || event.altKey) return false;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  const diagnostic = target.closest('[data-context-diagnostic]');
  if (!diagnostic) return false;
  const selection = window.getSelection();
  if (!selection || !diagnostic.contains(selection.anchorNode) || !diagnostic.contains(selection.focusNode)) return false;
  const text = selection.toString();
  if (!text) return false;
  event.preventDefault();
  event.stopImmediatePropagation();
  void writeTextToClipboard(text);
  return true;
}
