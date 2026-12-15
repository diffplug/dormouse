import { useContext, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { blockRepeatActivation, useHoldKeysPastClose } from '../design';
import { keyboardFocusLost } from './parked-focus';
import { PassthroughPaneIdContext, TerminalContextContext, useDialogKeyboardOwner, WorkspaceActiveContext } from './wall-context';

/**
 * A prompt that grants trust, drawn inside pane `id`, which a program can raise
 * (`docs/specs/layout.md` -> "Keyboard shortcuts (command mode)"). It takes the
 * focus on itself, never on a choice, so an Enter or Space already on its way
 * presses nothing, and only while its pane holds the keyboard with the focus
 * lost or already in that pane: never from another pane, a dialog, or a
 * terminal context. It answers Esc alone, with `onEscape`, its declining
 * choice; a choice is pressed only once Tab reaches it. While focused it holds
 * the dialog lease, whose release hands the focus back to the pane. Spread the
 * result on its root, inside the pane's element.
 */
export function usePanePrompt(id: string, onEscape: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const workspaceActive = useContext(WorkspaceActiveContext);
  const passthroughPaneId = useContext(PassthroughPaneIdContext);
  const context = useContext(TerminalContextContext);
  const holdsKeyboard = workspaceActive && passthroughPaneId === id && context.id !== id;
  const [focused, setFocused] = useState(false);
  useDialogKeyboardOwner(focused);
  const holdPastClose = useHoldKeysPastClose();
  useEffect(() => {
    const prompt = ref.current;
    if (!holdsKeyboard || !prompt) return;
    if (keyboardFocusLost() || prompt.parentElement?.contains(document.activeElement)) prompt.focus({ preventScroll: true });
  }, [holdsKeyboard]);
  return {
    ref,
    tabIndex: -1,
    'data-pane-dialog': '',
    onFocus: () => setFocused(true),
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    },
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      event.stopPropagation();
      holdPastClose(event.nativeEvent);
      if (blockRepeatActivation(event.nativeEvent) || event.key !== 'Escape') return;
      event.preventDefault();
      onEscape();
    },
    onKeyUp: (event: KeyboardEvent<HTMLDivElement>) => event.stopPropagation(),
  };
}
