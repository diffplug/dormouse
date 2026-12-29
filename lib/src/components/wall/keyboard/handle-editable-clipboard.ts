import { readTextFromClipboard } from '../../../lib/clipboard';
import { writeTextToClipboard } from '../../../lib/clipboard-write';
import { isTerminalInputProxy, setNativeFieldValue } from '../../../lib/dom';
import { getPlatform } from '../../../lib/platform';
import { hasCopyModifier, hasPasteModifier } from './chords';

type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Restore editable-field clipboard chords when the adapter exposes a native
 * clipboard read. The focused field owns them in every Wall mode; xterm's input
 * proxy is excluded. See mouse-and-clipboard.md §8.9. */
export function handleEditableClipboard(e: KeyboardEvent): boolean {
  if (!hasPasteModifier(e) || e.altKey) return false;
  const key = e.key.toLowerCase();
  if (key !== 'c' && key !== 'x' && key !== 'v') return false;
  if (key !== 'v' && !hasCopyModifier(e)) return false;
  // Cheapest decisive gate first: on a host with native chords this is false for
  // the whole session, so it never pays for the DOM inspection below.
  if (!getPlatform().readClipboardText) return false;

  const el = e.target;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (isTerminalInputProxy(el) || el.readOnly || el.disabled) return false;

  e.preventDefault();
  e.stopImmediatePropagation();
  if (key === 'v') {
    const snapshot = fieldSnapshot(el);
    void readTextFromClipboard().then(text => {
      if (text) replaceSelection(el, text, snapshot);
    });
    return true;
  }
  // A browser never copies or cuts a password field's text; the chord is
  // still consumed so the wall's own Cmd/Ctrl+C handling never sees it.
  if (el instanceof HTMLInputElement && el.type === 'password') return true;
  const snapshot = fieldSnapshot(el);
  const { value, start, end } = snapshot;
  if (start !== end) {
    void writeTextToClipboard(value.slice(start ?? 0, end ?? 0)).then(copied => {
      if (key === 'x' && copied) replaceSelection(el, '', snapshot);
    });
  }
  return true;
}

function fieldSnapshot(el: TextField) {
  return { value: el.value, start: el.selectionStart, end: el.selectionEnd };
}

function replaceSelection(el: TextField, text: string, snapshot: ReturnType<typeof fieldSnapshot>): void {
  // Both callers await the clipboard first — an IPC roundtrip on the standalone
  // host — and the field can unmount in that window (Escape, or the blur that
  // commits a rename). `execCommand` edits whatever is focused *now*, which by
  // then is often xterm's helper textarea, so an unguarded edit would type the
  // clipboard into the shell.
  if (!el.isConnected || document.activeElement !== el || el.readOnly || el.disabled
    || el.value !== snapshot.value || el.selectionStart !== snapshot.start || el.selectionEnd !== snapshot.end) return;
  // `insertText` is the only edit that also lands in the native undo stack, but
  // it is deprecated and absent in some environments — fall through to the
  // manual edit when it is unavailable or refuses.
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return;

  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  setNativeFieldValue(el, `${el.value.slice(0, start)}${text}${el.value.slice(end)}`);
  const caret = start + text.length;
  el.setSelectionRange(caret, caret);
}
