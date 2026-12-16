import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginQuitProgress,
  getQuitConfirmIntent,
  cancelQuit,
  dismissQuitConfirm,
  getQuitConfirmChar,
  getQuitConfirmWorkspaceNames,
  confirmQuit,
  getQuitConfirmPhase,
  openQuitConfirm,
  subscribeQuitConfirm,
  _resetQuitConfirmForTesting,
} from "./quit-confirm-store";

import { chromeKeyboardHeld } from '../../lib/src/components/wall/chrome-keyboard-lease';
import { createWorkspace, closeWorkspace, moveWorkspace, renameWorkspace, resetWorkspaces, setActiveWorkspace } from 'dormouse-lib/lib/workspace-store';
import { getWorkspaceUiSnapshot, requestConfirmation, resetWorkspaceUi, setOverflowWorkspaces, setRenamingWorkspace, setWorkspaceMoveError } from 'dormouse-lib/lib/workspace-ui-store';
import { isWorkspaceTransferPending, resetWindowSessionAggregator, setWorkspaceTransferPending } from 'dormouse-lib/lib/window-session-aggregator';

// The gate↔orchestrator seam itself is covered by quit.test.ts.
const makeCtx = () => ({ confirm: vi.fn(), cancel: vi.fn() });

describe("quit-confirm store", () => {
  beforeEach(() => {
    _resetQuitConfirmForTesting();
    resetWorkspaces();
    resetWorkspaceUi();
    setOverflowWorkspaces([]);
    resetWindowSessionAggregator();
  });
  afterEach(() => _resetQuitConfirmForTesting());

  it("opens with phase 'open' and notifies subscribers", () => {
    const listener = vi.fn();
    subscribeQuitConfirm(listener);

    openQuitConfirm(makeCtx());

    expect(getQuitConfirmPhase()).toBe("open");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("cancel closes the dialog and calls ctx.cancel exactly once", () => {
    const ctx = makeCtx();
    openQuitConfirm(ctx);

    cancelQuit();
    expect(getQuitConfirmPhase()).toBeNull();
    expect(ctx.cancel).toHaveBeenCalledTimes(1);
    expect(ctx.confirm).not.toHaveBeenCalled();

    // A repeat cancel is a no-op.
    cancelQuit();
    expect(ctx.cancel).toHaveBeenCalledTimes(1);
  });

  it("confirm keeps the dialog up as 'quitting' and calls ctx.confirm exactly once", () => {
    const ctx = makeCtx();
    openQuitConfirm(ctx);

    confirmQuit();
    expect(getQuitConfirmPhase()).toBe("quitting");
    expect(ctx.confirm).toHaveBeenCalledTimes(1);

    // Double-confirm and late cancel are no-ops after the decision.
    confirmQuit();
    cancelQuit();
    expect(ctx.confirm).toHaveBeenCalledTimes(1);
    expect(ctx.cancel).not.toHaveBeenCalled();
    expect(getQuitConfirmPhase()).toBe("quitting");
  });

  it("refuses a redundant open while a dialog is already up, cancelling its context", () => {
    const first = makeCtx();
    const second = makeCtx();
    openQuitConfirm(first);
    openQuitConfirm(second);
    expect(second.cancel).toHaveBeenCalledTimes(1);

    confirmQuit();
    // The decision reaches the first request's context, not the refused one.
    expect(first.confirm).toHaveBeenCalledTimes(1);
    expect(first.cancel).not.toHaveBeenCalled();
    expect(second.confirm).not.toHaveBeenCalled();
  });

  it('keeps its letter and captured scope through focus, reorder and rename', () => {
    const second = createWorkspace({ id: 'second', name: 'Second' });
    const ctx = makeCtx();
    openQuitConfirm(ctx);
    const char = getQuitConfirmChar();
    const names = getQuitConfirmWorkspaceNames();
    expect(char).toMatch(/^[a-z]$/);
    expect(names).toContain('Second');
    setActiveWorkspace('workspace:1');
    moveWorkspace(second.id, 0);
    renameWorkspace(second.id, 'Renamed');
    expect(getQuitConfirmChar()).toBe(char);
    expect(getQuitConfirmWorkspaceNames()).toBe(names);
    expect(ctx.cancel).not.toHaveBeenCalled();
  });

  it.each(['arrival', 'departure'])('cancels a pending decision on workspace %s', (change) => {
    createWorkspace({ id: 'second' });
    const ctx = makeCtx();
    openQuitConfirm(ctx);
    if (change === 'arrival') createWorkspace({ id: 'third' });
    else closeWorkspace('second');
    expect(ctx.cancel).toHaveBeenCalledExactlyOnceWith();
    expect(getQuitConfirmPhase()).toBeNull();
    expect(chromeKeyboardHeld()).toBe(false);
    createWorkspace({ id: 'fourth' });
    expect(ctx.cancel).toHaveBeenCalledTimes(1);
  });

  it('clears competing chrome without dropping transfer guards or the strip\'s hidden tabs', () => {
    const answer = vi.fn();
    setOverflowWorkspaces(['workspace:2']);
    requestConfirmation({ id: 'workspace:1', char: 'a', answer });
    setRenamingWorkspace('workspace:1');
    setWorkspaceMoveError({ id: 'workspace:1', reason: 'Wait for the Tool browser to connect' });
    setWorkspaceTransferPending('workspace:1', true);
    openQuitConfirm(makeCtx());
    expect(getWorkspaceUiSnapshot()).toEqual({ confirmation: null, renamingId: null, moveError: null, menu: null, overflowIds: ['workspace:2'], overflowMenu: false });
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
    expect(isWorkspaceTransferPending('workspace:1')).toBe(true);
    expect(chromeKeyboardHeld()).toBe(true);
  });

  it('holds one keyboard lease through commitment and releases it on matching dismissal', () => {
    openQuitConfirm(makeCtx(), { kind: 'close-window' });
    expect(chromeKeyboardHeld()).toBe(true);
    confirmQuit();
    expect(chromeKeyboardHeld()).toBe(true);
    dismissQuitConfirm('quit');
    expect(chromeKeyboardHeld()).toBe(true);
    dismissQuitConfirm('close-window');
    expect(chromeKeyboardHeld()).toBe(false);
    openQuitConfirm(makeCtx());
    _resetQuitConfirmForTesting();
    expect(chromeKeyboardHeld()).toBe(false);
  });


  it('owns an all-idle progress request and releases its lease on reset', () => {
    beginQuitProgress({ kind: 'close-window', discardsUpdate: true });
    expect(getQuitConfirmPhase()).toBe('quitting');
    expect(getQuitConfirmIntent()).toEqual({ kind: 'close-window', discardsUpdate: true });
    expect(chromeKeyboardHeld()).toBe(true);
    cancelQuit();
    expect(getQuitConfirmPhase()).toBe('quitting');
    _resetQuitConfirmForTesting();
    expect(getQuitConfirmPhase()).toBeNull();
    expect(chromeKeyboardHeld()).toBe(false);
  });

});
