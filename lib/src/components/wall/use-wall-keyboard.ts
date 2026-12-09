import { useEffect, useRef } from 'react';
import { handleDualTap } from './keyboard/handle-dual-tap';
import { handleContextCopy } from './keyboard/handle-context-copy';
import { handleEditableClipboard } from './keyboard/handle-editable-clipboard';
import { handleMouseSelectionKeys } from './keyboard/handle-mouse-selection-keys';
import { handleKillConfirm } from './keyboard/handle-kill-confirm';
import { handleInterrupt, isInterruptChord } from './keyboard/handle-interrupt';
import { isBareModifierKey } from './keyboard/chords';
import { cancelUiSelectAll } from './keyboard/cancel-ui-select-all';
import { handlePaneShortcuts } from './keyboard/handle-pane-shortcuts';
import { handlePaneNavigation } from './keyboard/handle-pane-navigation';
import { handleWorkspaceShortcuts } from './keyboard/handle-workspace-shortcuts';
import { handleSidebarChord } from './keyboard/handle-sidebar-chord';
import { handleStrayKey, handleStrayKeyPrompt } from './keyboard/handle-stray-key';
import { dualTap, newDualTapState } from '../../lib/dual-tap';
import { getLeaderGesture } from '../../lib/command-mode-gesture';
import { chromeKeyboardHeld } from './chrome-keyboard-lease';
import { isArrowKey, type NavHistoryRef, type WallKeyboardCtx } from './keyboard/types';

// Keystrokes an active Wall has already answered. A key that activates another
// Workspace commits that Wall's `active` in the microtask checkpoint the browser
// runs between listeners, so without this claim its listener would answer the
// same key too.
const answeredKeys = new WeakSet<KeyboardEvent>();

// Physical keys whose last keydown a Wall consumed. Their keyup is consumed
// too: under win32-input-mode (and kitty release events) xterm reports the
// release to the program, which would get half of a key it never saw and, as
// user input, dismiss the copy editor that key just opened.
const consumedKeys = new Set<string>();

/** Records a key a context answered after the Wall's listener passed it on, so its
 *  repeats and its keyup are consumed as the Wall's own keys are. */
export function markKeyConsumed(code: string): void {
  consumedKeys.add(code);
}

/** Returns the Wall's arrow breadcrumb, which a crossing from another Wall seeds. */
export function useWallKeyboard(ctx: WallKeyboardCtx): NavHistoryRef {
  const navHistory = useRef<NavHistoryRef['current']>(null);

  // Refs are stable across renders, so the handler can close over `ctx` once
  // and never re-subscribe. Stuffing every prop into deps would re-bind the
  // listener on every Wall render and break dual-tap timing.
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    const taps = newDualTapState();

    const handler = (e: KeyboardEvent) => {
      const c = ctxRef.current;
      // An inactive Wall keeps its listeners but dispatches nothing:
      // exactly one Wall answers window input (docs/specs/layout.md →
      // "Workspaces").
      if (!c.activeRef.current || answeredKeys.has(e)) return;
      answeredKeys.add(e);
      // A held key the Wall consumed stays consumed: its first press may have
      // moved focus into xterm (Enter entering passthrough), where each repeat
      // would be typed. Arrows keep repeating to navigate.
      if (e.repeat && consumedKeys.has(e.code) && !isArrowKey(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      cancelUiSelectAll(e);
      dispatch(e, c);
      if (e.defaultPrevented) consumedKeys.add(e.code);
      else consumedKeys.delete(e.code);
    };

    // Plain stopPropagation keeps the release from xterm's textarea while other
    // window listeners (the mouse router's Alt tracking) still see it.
    const onKeyUp = (e: KeyboardEvent) => {
      if (consumedKeys.delete(e.code)) e.stopPropagation();
      // Firefox on Windows and Linux focuses its menu bar when a bare Alt is
      // released, unless the page cancels the release; the gesture's second
      // key would then never reach the page. Only the keyup is cancelled: a
      // cancelled keydown would be recorded as consumed and hide the release
      // from xterm.
      const gesture = getLeaderGesture();
      if (e.code === gesture.first || e.code === gesture.second) e.preventDefault();
    };

    const dispatch = (e: KeyboardEvent, c: WallKeyboardCtx) => {
      // Before the context branch, so its keys cancel a pending tap too.
      const gesture = getLeaderGesture();
      const leader = dualTap(gesture, taps, e);
      // Before every branch: the sidebar chord works in both modes and contexts.
      if (handleSidebarChord(e)) return;
      const context = (e.target as HTMLElement | null)?.closest?.('[data-terminal-context]');
      if (context) {
        // Only the completing press: other bare modifiers inside a context are its own.
        if (leader && handleDualTap(e, c, leader, gesture)) return;
        if (handleContextCopy(e)) return;
        if (handleEditableClipboard(e)) return;
        const terminalElement = (e.target as HTMLElement).closest<HTMLElement>('[data-aux-terminal], [data-context-terminal]');
        const auxId = terminalElement?.dataset.auxTerminal ?? terminalElement?.dataset.contextTerminal;
        // A focused context terminal takes the keyboard whatever the Wall's
        // mode, so its copy editor gets its passthrough keys.
        if (auxId) handleMouseSelectionKeys(e, { ...c, selectedIdRef: { current: auxId }, modeRef: { current: 'passthrough' } });
        return;
      }
      // Any key but the next press (or its Ctrl) drops an interrupt charge,
      // whichever handler answers it.
      if (!isInterruptChord(e) && !isBareModifierKey(e)) c.clearInterrupt();
      if (handleDualTap(e, c, leader, gesture)) return;
      // Before every mode/renaming gate below: a focused text field owns its
      // clipboard chords no matter what the wall is doing.
      if (handleEditableClipboard(e)) return;
      if (handleMouseSelectionKeys(e, c)) return;
      if (c.modeRef.current === 'passthrough') return;
      // A pane rename, or chrome outside every Wall holding the lease (the
      // Workspace strip's rename editor / close confirmation).
      if (c.renamingRef.current || chromeKeyboardHeld()) return;
      if (handleKillConfirm(e, c)) return;
      if (handleStrayKeyPrompt(e, c)) return;
      if (c.dialogKeyboardActiveRef.current) return;
      if (handleInterrupt(e, c)) return;
      if (handleWorkspaceShortcuts(e, c)) return;
      if (handlePaneShortcuts(e, c, navHistory)) return;
      if (handlePaneNavigation(e, c, navHistory)) return;
      handleStrayKey(e, c);
    };

    window.addEventListener('keydown', handler, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', handler, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);
  return navHistory;
}
