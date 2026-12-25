import { useCallback, useRef, useState } from 'react';
import { isComposingKey } from '../../lib/dom';

/** Past a fitted draft's last character, for the caret. */
const CARET_ROOM_PX = 2;

interface InlineEditInputProps {
  /** Seed value, read once at mount. Later changes are ignored — the field
   *  belongs to the user from the moment it opens. */
  initialValue: string;
  className: string;
  /** Enter, and blur when `blurAction` is `'submit'`. Gets the element so the
   *  caller can anchor a popover under the field it came from. */
  onSubmit: (value: string, el: HTMLInputElement) => void;
  /** Escape, and blur when `blurAction` is `'cancel'`. */
  onCancel: () => void;
  /** What losing focus means: pane and Workspace titles commit (`'submit'`), the URL editor
   *  discards like a browser omnibox (`'cancel'`). */
  blurAction: 'submit' | 'cancel';
  /** Whether Enter or a submitting blur still submits when nothing was typed
   *  (default true). `false` turns that into `onCancel`: only the field knows
   *  it was untouched, since the seed is read once and the caller's value may
   *  have moved since. */
  submitUntouched?: boolean;
  /** Size the field to its draft, in `ch` — exact only in a monospace font —
   *  rather than the browser's default 20 characters. It keeps room for the
   *  caret past the last character: WebKit scrolls a field whose caret would
   *  touch its edge, clipping the first letter. */
  fitDraft?: boolean;
  [key: `data-${string}`]: string;
}

/**
 * The inline editor behind pane and Workspace rename and the browser URL bar.
 *
 * It owns the draft in its own state and mounts pre-selected exactly once. Both
 * halves matter: pane headers re-render constantly (activity, terminal state,
 * agent-browser chrome), and the field must survive that untouched. An
 * uncontrolled `<input defaultValue>` with an inline `ref={(el) => el?.select()}`
 * does not — the arrow is a new function identity every render, so React
 * detaches and reattaches the ref and re-selects the text mid-edit, making the
 * next keystroke replace everything typed so far (`docs/specs/layout.md` →
 * "Inline rename").
 *
 * Mounting is the reset: callers render this only while editing, so each
 * editing session gets a fresh draft seeded from `initialValue`.
 */
export function InlineEditInput({
  initialValue,
  className,
  onSubmit,
  onCancel,
  blurAction,
  submitUntouched = true,
  fitDraft = false,
  ...dataAttrs
}: InlineEditInputProps) {
  const [draft, setDraft] = useState(initialValue);
  // Stable identity ⇒ React attaches it once, on mount, and never re-runs it.
  const selectOnMount = useCallback((el: HTMLInputElement | null) => { el?.select(); }, []);
  // Enter/Escape already decided the outcome; the blur that follows the
  // resulting unmount must not submit a second time (or undo an Escape).
  const settledRef = useRef(false);
  const touchedRef = useRef(false);
  const submit = (el: HTMLInputElement) => {
    if (!submitUntouched && !touchedRef.current) onCancel();
    else onSubmit(draft, el);
  };

  return (
    <input
      {...dataAttrs}
      className={className}
      style={fitDraft ? { width: `calc(${Math.max(1, [...draft].length)}ch + ${CARET_ROOM_PX}px)` } : undefined}
      value={draft}
      autoFocus
      ref={selectOnMount}
      onChange={(e) => { touchedRef.current = true; setDraft(e.target.value); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (isComposingKey(e.nativeEvent)) return;
        if (e.key === 'Enter') {
          settledRef.current = true;
          submit(e.currentTarget);
        } else if (e.key === 'Escape') {
          settledRef.current = true;
          onCancel();
        }
      }}
      onBlur={(e) => {
        if (settledRef.current) return;
        settledRef.current = true;
        if (blurAction === 'submit') submit(e.currentTarget);
        else onCancel();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    />
  );
}
