import type { ILink, ILinkProvider, IMarker, Terminal } from '@xterm/xterm';
import {
  beginDrag,
  dragShape,
  endDrag,
  getMouseSelectionState,
  isDragging,
  setHintToken,
  setOverride,
  setSelection,
  updateDrag,
} from './mouse-selection';
import { openCopyEditor } from './copy-editor';
import { multiClickSpan, terminalCopyBuffer } from './copy-text';
import { boundaryAt, dragCells, type PointerBoundary } from './drag-cells';
import { markRow } from './selection-reflow';
import { detectTokenInBuffer } from './smart-token';
import type { TerminalOverlayDims } from './terminal-store';

/**
 * Dispatched on a terminal's element, bubbling, when a touch or pen press the
 * router owns ends where it began without becoming a selection drag. The router
 * consumes such a press's moves and release at `window`, so this is how a
 * composition around the terminal learns of the tap (`MobileTerminalUi`).
 */
export const TERMINAL_TAP_EVENT = 'dormouse:terminal-tap';
export interface TerminalTapDetail {
  pointerId: number;
}

const OVERRIDE_MOUSE_EVENTS = ['mousemove', 'mouseup', 'wheel', 'click', 'dblclick', 'auxclick', 'contextmenu'] as const;

function consumePointerEvent(ev: MouseEvent | PointerEvent, stopImmediate = false): void {
  ev.preventDefault();
  ev.stopPropagation();
  if (stopImmediate) ev.stopImmediatePropagation();
}

function isNonMousePointerEvent(ev: MouseEvent | PointerEvent): ev is PointerEvent {
  return 'pointerType' in ev && ev.pointerType !== 'mouse';
}

// Defer the override clear so any same-tick listener that re-reads the state
// (e.g. xterm's own mouseup handler) still sees `temporary` and can emit its
// trailing report before we flip back to `off`.
function clearTemporaryOverrideAfterMouseDispatch(id: string): void {
  if (getMouseSelectionState(id).override !== 'temporary') return;
  queueMicrotask(() => {
    if (getMouseSelectionState(id).override === 'temporary') {
      setOverride(id, 'off');
    }
  });
}

// xterm exposes link activation publicly, but locating a link requires its
// built-in OSC 8 provider (first registered, with a synchronous reply).
// Read the buffer even when returning to the same cell after a dialog:
// xterm clears hover on mouseleave and caches the last cell across re-entry.
function oscLinkAt(terminal: Terminal, row: number, col: number): ILink | undefined {
  const { _core } = terminal as unknown as { _core?: { _linkProviderService: { linkProviders: ILinkProvider[] } } };
  let found: ILink | undefined;
  const x = col + 1;
  const y = row + 1;
  _core?._linkProviderService.linkProviders[0]?.provideLinks(y, links => {
    // Every returned range intersects this row, including wrapped links.
    found = links?.find(({ range: { start, end } }) =>
      (start.y < y || start.x <= x) && (end.y > y || x <= end.x));
  });
  return found;
}

export function attachTerminalMouseRouter({
  id,
  terminal,
  element,
  getOverlayDims,
  shiftClaimsMouse,
}: {
  id: string;
  terminal: Terminal;
  element: HTMLDivElement;
  getOverlayDims: (id: string) => TerminalOverlayDims | null;
  /** Whether a Shift-held primary press over a mouse-reporting program is the
   *  terminal's (spec §6.1): off macOS, as xterm.js's own convention has it. */
  shiftClaimsMouse: boolean;
}): () => void {
  /** The cell under the pointer, and (`b`) the cell boundary nearest it,
   *  which is what a selection edge takes (spec §3.1). */
  const computeCell = (ev: { clientX: number; clientY: number }): { row: number; col: number; b: number; startedInScrollback: boolean } => {
    const dims = getOverlayDims(id);
    if (!dims) {
      return { row: 0, col: 0, b: 0, startedInScrollback: false };
    }
    const elementRect = element.getBoundingClientRect();
    const offsetX = ev.clientX - elementRect.left - dims.gridLeft;
    const offsetY = ev.clientY - elementRect.top - dims.gridTop;
    const col = Math.min(dims.cols - 1, Math.max(0, Math.floor(offsetX / dims.cellWidth)));
    const viewportRow = Math.min(dims.rows - 1, Math.max(0, Math.floor(offsetY / dims.cellHeight)));
    const absRow = dims.viewportY + viewportRow;
    const startedInScrollback = absRow < dims.baseY;
    return { row: absRow, col, b: boundaryAt(offsetX, dims.cellWidth, dims.cols), startedInScrollback };
  };

  // xterm's linkifier listens on its screen, not our outer wrapper. Capture
  // there so even a plain click's retargeted mouseup reaches the link handler.
  // Take capture on pointerdown: the first move may already be outside the iframe.
  const mouseCaptureElement = element.querySelector<HTMLElement>('.xterm-screen') ?? element;
  const DRAG_THRESHOLD_PX_SQ = 16;
  const pastDragThreshold = (from: { clientX: number; clientY: number }, ev: { clientX: number; clientY: number }) => {
    const dx = ev.clientX - from.clientX;
    const dy = ev.clientY - from.clientY;
    return dx * dx + dy * dy >= DRAG_THRESHOLD_PX_SQ;
  };
  // The active drag's edges as pointer boundaries; the store holds the cells
  // they resolve to, which depend on the shape and on which edge is earlier.
  let dragAnchor: PointerBoundary | null = null;
  let dragHead: PointerBoundary | null = null;
  // The anchor's row while a drag lasts: once scrollback is full, each new
  // line trims one off the top and every absolute row shifts.
  let anchorMarker: IMarker | null = null;
  const releaseAnchor = () => {
    anchorMarker?.dispose();
    anchorMarker = null;
  };
  const applyDrag = (altKey: boolean) => {
    const sel = getMouseSelectionState(id).selection;
    if (!dragAnchor || !dragHead || !sel?.dragging) return;
    if (anchorMarker?.isDisposed) {
      // The row the drag began on was trimmed away.
      releaseAnchor();
      setSelection(id, null);
      return;
    }
    if (anchorMarker) dragAnchor = { ...dragAnchor, row: anchorMarker.line };
    const { anchor, head } = dragCells(dragAnchor, dragHead, dragShape(altKey, sel.blockLatched) === 'block', terminal.cols);
    updateDrag(id, { row: head.row, col: head.col, altKey, anchor });
  };
  // Touch has no Alt key, so a double-tap-then-drag is how a block selection is
  // started on touch. A second touch within this window and distance of the
  // previous one (which ended as a tap) arms block mode for the drag it begins.
  const DOUBLE_TAP_MS = 300;
  const DOUBLE_TAP_DIST_PX_SQ = 24 * 24;
  let pendingDrag: {
    row: number;
    col: number;
    b: number;
    altKey: boolean;
    block: boolean;
    clientX: number;
    clientY: number;
    touchLike: boolean;
    /** A mouse double or triple click, which selected at its press: its
     *  release opens the editor over that selection unless it became a drag. */
    multiClick: boolean;
  } | null = null;
  let activePointerId: number | null = null;
  // The latest primary mouse press the terminal owns, for onScreenMouseDown.
  let ownedMousePress: MouseEvent | null = null;
  let suppressSyntheticMouseUntil = 0;
  // The most recent touch that ended as a tap (no drag), used to recognize a double-tap.
  let lastTouchTap: { time: number; x: number; y: number } | null = null;
  // Set while we hold pointer capture for a mouse drag. Chromium delivers the
  // captured pointerup across the iframe boundary even when the button is
  // released over the host page, which lets us finalize an outside release at
  // once instead of waiting for the window-mousemove heal.
  let mouseDragPointerId: number | null = null;
  // True between a captured mouse pointerup we saw and the compatibility mouseup
  // we expect to follow it for an *inside* release; see onWindowPointerUp.
  let awaitingOutsideMouseUp = false;
  // A mouse drag the inside program owns (spec §3.8). Its events reach the
  // program untouched; this only remembers where it went, so a copy chord can
  // open the editor over what the program is highlighting.
  let programDrag: { row: number; b: number; clientX: number; clientY: number; last: { clientX: number; clientY: number } | null } | null = null;

  let pressedLink: ILink | undefined;

  const terminalOwnsEvent = (ev: MouseEvent | PointerEvent) => {
    const state = getMouseSelectionState(id);
    const cell = computeCell(ev);
    const terminalOwns =
      state.mouseReporting === 'none'
      || state.override !== 'off'
      || cell.startedInScrollback
      || (shiftClaimsMouse && ev.shiftKey && ev.button === 0);
    return { state, cell, terminalOwns };
  };
  // Whether the current gesture's events are kept from xterm.js: decided at
  // its press and latched until its release (spec §6.1).
  let gestureSuppressesNative = false;

  const beginPendingDrag = (
    ev: MouseEvent | PointerEvent,
    opts: { touchLike: boolean; block?: boolean },
  ) => {
    const { state, cell, terminalOwns } = terminalOwnsEvent(ev);
    // Touch suppresses compatibility mousedown, so the editor's mouse listener
    // cannot clear a previous selection for us.
    setSelection(id, null);
    setHintToken(id, null);
    if (!terminalOwns) {
      programDrag = ev.button === 0 && !opts.touchLike
        ? { row: cell.row, b: cell.b, clientX: ev.clientX, clientY: ev.clientY, last: null }
        : null;
      return false;
    }
    const suppressNativeMouse = state.mouseReporting !== 'none';
    gestureSuppressesNative = suppressNativeMouse;
    if (suppressNativeMouse || opts.touchLike) {
      consumePointerEvent(ev, true);
      terminal.focus();
    }
    // Only the primary button can begin a selection — and a non-primary press
    // must leave no pendingDrag behind, or its release would read as the paired
    // click that ends a temporary override (spec §2).
    if (ev.button !== 0) return true;
    // A press on a link is the link's: a double-click there pins its preview.
    const multiClick = !opts.touchLike && ev.detail >= 2 && !mouseCaptureElement.classList.contains('xterm-cursor-pointer');
    const clickSpan = multiClick ? multiClickSpan(terminalCopyBuffer(terminal), cell, ev.detail) : null;
    if (clickSpan) {
      const { start, end } = clickSpan;
      setSelection(id, {
        startRow: start.row,
        startCol: start.col,
        endRow: end.row,
        endCol: end.col,
        shape: 'linewise',
        dragging: false,
      });
    }
    pendingDrag = {
      row: cell.row,
      col: cell.col,
      b: cell.b,
      altKey: ev.altKey,
      block: opts.block ?? false,
      clientX: ev.clientX,
      clientY: ev.clientY,
      touchLike: opts.touchLike,
      multiClick: clickSpan !== null,
    };
    if (!opts.touchLike) ownedMousePress = ev;
    return true;
  };

  const updatePendingOrActiveDrag = (ev: MouseEvent | PointerEvent) => {
    let consumed = false;
    if (pendingDrag) {
      if (gestureSuppressesNative || pendingDrag.touchLike) {
        consumePointerEvent(ev, true);
        consumed = true;
      }
      if (!pastDragThreshold(pendingDrag, ev)) return;
      // Touch has no Alt to read mid-drag, so its double-tap block mode latches
      // on the selection for the whole drag; desktop Alt stays live. A tap can
      // no longer chain into the next press once a drag has begun.
      lastTouchTap = null;
      beginDrag(id, {
        row: pendingDrag.row,
        col: pendingDrag.col,
        altKey: pendingDrag.altKey,
        blockLatched: pendingDrag.block,
      });
      dragAnchor = { row: pendingDrag.row, b: pendingDrag.b };
      releaseAnchor();
      if (terminal.buffer.active.type === 'normal') anchorMarker = markRow(terminal, pendingDrag.row);
      terminal.clearSelection();
      pendingDrag = null;
    }
    if (!isDragging(id)) return;
    const cell = computeCell(ev);
    dragHead = { row: cell.row, b: cell.b };
    applyDrag(ev.altKey);
    if (!consumed) consumePointerEvent(ev, gestureSuppressesNative || isNonMousePointerEvent(ev));

    setHintToken(id, detectTokenInBuffer(terminal.buffer.active, cell.row, cell.col));
  };

  const finishPendingOrActiveDrag = (ev: MouseEvent | PointerEvent) => {
    // Only the primary button leaves a pendingDrag (see beginPendingDrag), and an
    // active drag only ever grows out of one — so neither path below is ever
    // finished by a non-primary button. The window-mousemove backstop reaches
    // both: a mousemove reports button 0.
    if (ev.button !== 0) return;
    if (pendingDrag) {
      if (gestureSuppressesNative || pendingDrag.touchLike) consumePointerEvent(ev, true);
      // A touch press that releases without ever dragging is a tap — remember it
      // so the next press can be recognized as a double-tap (block selection).
      if (pendingDrag.touchLike) {
        lastTouchTap = { time: Date.now(), x: ev.clientX, y: ev.clientY };
        if ('pointerId' in ev && !pastDragThreshold(pendingDrag, ev)) {
          element.dispatchEvent(new CustomEvent<TerminalTapDetail>(TERMINAL_TAP_EVENT, {
            bubbles: true,
            detail: { pointerId: ev.pointerId },
          }));
        }
      }
      // A press left unconsumed reaches xterm.js, whose own selection follows a
      // move under the drag threshold across a cell's midpoint; a click must
      // leave none painted.
      if (terminal.hasSelection()) terminal.clearSelection();
      if (pendingDrag.multiClick) openCopyEditor(id, terminal);
      clearTemporaryOverrideAfterMouseDispatch(id);
      pendingDrag = null;
      return;
    }
    releaseAnchor();
    if (!isDragging(id)) return;
    endDrag(id);
    setHintToken(id, null);
    openCopyEditor(id, terminal);
    clearTemporaryOverrideAfterMouseDispatch(id);
    consumePointerEvent(ev, gestureSuppressesNative || isNonMousePointerEvent(ev));
  };

  /** Remember where a program drag is, once it is a drag; the cell is measured
   *  once, at release. */
  const trackProgramDrag = (ev: MouseEvent) => {
    if (programDrag && (programDrag.last || pastDragThreshold(programDrag, ev))) {
      programDrag.last = { clientX: ev.clientX, clientY: ev.clientY };
    }
  };

  /** Keep a program drag that moved as a shadow selection: no outline and no
   *  editor until the copy chord (spec §3.8). */
  const finishProgramDrag = () => {
    const drag = programDrag;
    programDrag = null;
    if (!drag?.last || getMouseSelectionState(id).mouseReporting === 'none') return;
    const end = computeCell(drag.last);
    const { anchor, head } = dragCells(drag, end, false, terminal.cols);
    setSelection(id, {
      startRow: anchor.row,
      startCol: anchor.col,
      endRow: head.row,
      endCol: head.col,
      shape: 'linewise',
      dragging: false,
      owner: 'program',
    });
  };

  const onMouseDown = (ev: MouseEvent) => {
    if (Date.now() < suppressSyntheticMouseUntil) {
      consumePointerEvent(ev, true);
      return;
    }
    if (ev.button === 0) pressedLink = undefined;
    beginPendingDrag(ev, { touchLike: false });
  };

  // xterm's screen handles links. Its parent handles selection and reports a
  // press to the PTY, arming the corresponding document-level release listener.
  const onScreenMouseDown = (ev: MouseEvent) => {
    if (programDrag && ev.button === 0) {
      const { row, col } = computeCell(ev);
      pressedLink = oscLinkAt(terminal, row, col);
      if (!pressedLink) return;
      programDrag = null;
    } else if (ev !== ownedMousePress || (ev.detail < 2 && !ev.shiftKey)) {
      return;
    }
    consumePointerEvent(ev);
    terminal.focus();
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (ev.pointerType === 'mouse') {
      if (ev.button !== 0) return;
      if (!terminalOwnsEvent(ev).terminalOwns) return;
      try {
        mouseCaptureElement.setPointerCapture(ev.pointerId);
        mouseDragPointerId = ev.pointerId;
      } catch {
        // The window-mousemove heal still covers an outside release.
        mouseDragPointerId = null;
      }
      return;
    }
    if (!ev.isPrimary) return;
    // Double-tap = this press lands soon after, and near, the previous touch that
    // ended as a tap. Recording only on a tap release (not on a drag) keeps two
    // quick consecutive drags from masquerading as a double-tap.
    const dx = ev.clientX - (lastTouchTap?.x ?? 0);
    const dy = ev.clientY - (lastTouchTap?.y ?? 0);
    const doubleTap = lastTouchTap !== null
      && Date.now() - lastTouchTap.time <= DOUBLE_TAP_MS
      && dx * dx + dy * dy <= DOUBLE_TAP_DIST_PX_SQ;
    const handled = beginPendingDrag(ev, { touchLike: true, block: doubleTap });
    if (!handled) return;
    activePointerId = ev.pointerId;
    suppressSyntheticMouseUntil = Date.now() + 800;
    try {
      element.setPointerCapture(ev.pointerId);
    } catch {
      // Pointer capture is a best-effort continuity aid; window listeners still
      // keep the drag alive in browsers that reject capture here.
    }
  };

  const onOverrideMouseEvent = (ev: MouseEvent) => {
    if (Date.now() < suppressSyntheticMouseUntil) {
      consumePointerEvent(ev, true);
      return;
    }
    const state = getMouseSelectionState(id);
    if (state.mouseReporting === 'none' || state.override === 'off') return;
    consumePointerEvent(ev, true);
  };

  const onWindowMouseMove = (ev: MouseEvent) => {
    // Backstop for engines that don't deliver a cross-frame captured pointerup
    // (see onPointerDown). A mouse drag is otherwise kept alive only by the
    // window 'mouseup' below, and when the button is released outside our iframe
    // that mouseup is delivered to the host document and never reaches us,
    // leaving the drag stuck. The next move we see (e.g. when the pointer
    // re-enters) reports no buttons held — treat that as the mouseup we missed
    // and finalize the drag in place. A genuine drag that leaves and re-enters
    // still holding the button reports buttons===1, so this never fires mid-drag.
    if (ev.buttons === 0 && (pendingDrag || isDragging(id))) {
      finishPendingOrActiveDrag(ev);
      return;
    }
    if (programDrag) {
      if (ev.buttons === 0) finishProgramDrag();
      else trackProgramDrag(ev);
    }
    updatePendingOrActiveDrag(ev);
  };

  const onWindowMouseUp = (ev: MouseEvent) => {
    // The button came up inside the iframe; cancel any pending outside-release
    // finalize (see onWindowPointerUp) and end the drag through the normal path.
    awaitingOutsideMouseUp = false;
    if (pressedLink && ev.button === 0) {
      const down = pressedLink;
      pressedLink = undefined;
      if (!ev.composedPath().includes(mouseCaptureElement)) return;
      // We own the release even if the target moved or was repainted. Only a
      // release on the same link runs the provider's normal activation.
      consumePointerEvent(ev);
      const { row, col } = computeCell(ev);
      const up = oscLinkAt(terminal, row, col);
      if (up && up.text === down.text &&
          up.range.start.x === down.range.start.x && up.range.start.y === down.range.start.y &&
          up.range.end.x === down.range.end.x && up.range.end.y === down.range.end.y) {
        up.activate(ev, up.text);
      }
      return;
    }
    if (programDrag && ev.button === 0) {
      trackProgramDrag(ev);
      finishProgramDrag();
    }
    finishPendingOrActiveDrag(ev);
  };

  const onWindowPointerMove = (ev: PointerEvent) => {
    if (ev.pointerType === 'mouse') return;
    if (activePointerId !== ev.pointerId) return;
    updatePendingOrActiveDrag(ev);
  };

  const onWindowPointerUp = (ev: PointerEvent) => {
    if (ev.pointerType === 'mouse') {
      if (mouseDragPointerId !== ev.pointerId) return;
      mouseDragPointerId = null;
      // Capture auto-releases on pointerup, but be explicit.
      try {
        mouseCaptureElement.releasePointerCapture(ev.pointerId);
      } catch {
        // already released
      }
      if (!(pendingDrag || isDragging(id))) return;
      // Defer to a macrotask, not a microtask: the compatibility mouseup for an
      // inside release is dispatched in this same task (right after this
      // pointerup), and a microtask would run before it. If that mouseup
      // arrives, onWindowMouseUp finalizes through the established path and
      // clears this flag; only when it doesn't — the button was released outside
      // the iframe, where Chromium still delivers this captured pointerup — do we
      // finalize here.
      awaitingOutsideMouseUp = true;
      const releaseEvent = ev;
      setTimeout(() => {
        if (!awaitingOutsideMouseUp) return;
        awaitingOutsideMouseUp = false;
        finishPendingOrActiveDrag(releaseEvent);
      }, 0);
      return;
    }
    if (activePointerId !== ev.pointerId) return;
    finishPendingOrActiveDrag(ev);
    activePointerId = null;
    try {
      element.releasePointerCapture(ev.pointerId);
    } catch {
      // See setPointerCapture comment above.
    }
  };

  const onWindowPointerCancel = (ev: PointerEvent) => {
    if (ev.pointerType === 'mouse') {
      pressedLink = undefined;
      return;
    }
    if (activePointerId !== ev.pointerId) return;
    pendingDrag = null;
    activePointerId = null;
    releaseAnchor();
    setSelection(id, null);
    setHintToken(id, null);
    consumePointerEvent(ev, true);
    try {
      element.releasePointerCapture(ev.pointerId);
    } catch {
      // See setPointerCapture comment above.
    }
  };

  const onAltChange = (ev: KeyboardEvent) => {
    const sel = getMouseSelectionState(id).selection;
    if (!sel?.dragging) return;
    // Unrelated keys must keep the edge e extended (§5.3).
    if (sel.shape !== dragShape(ev.altKey, sel.blockLatched)) applyDrag(ev.altKey);
  };

  element.addEventListener('mousedown', onMouseDown, true);
  element.addEventListener('pointerdown', onPointerDown, true);
  mouseCaptureElement.addEventListener('mousedown', onScreenMouseDown);
  for (const type of OVERRIDE_MOUSE_EVENTS) {
    element.addEventListener(type, onOverrideMouseEvent, true);
  }
  window.addEventListener('mousemove', onWindowMouseMove, true);
  window.addEventListener('mouseup', onWindowMouseUp, true);
  window.addEventListener('pointermove', onWindowPointerMove, true);
  window.addEventListener('pointerup', onWindowPointerUp, true);
  window.addEventListener('pointercancel', onWindowPointerCancel, true);
  window.addEventListener('keydown', onAltChange, true);
  window.addEventListener('keyup', onAltChange, true);

  return () => {
    releaseAnchor();
    element.removeEventListener('mousedown', onMouseDown, true);
    element.removeEventListener('pointerdown', onPointerDown, true);
    mouseCaptureElement.removeEventListener('mousedown', onScreenMouseDown);
    for (const type of OVERRIDE_MOUSE_EVENTS) {
      element.removeEventListener(type, onOverrideMouseEvent, true);
    }
    window.removeEventListener('mousemove', onWindowMouseMove, true);
    window.removeEventListener('mouseup', onWindowMouseUp, true);
    window.removeEventListener('pointermove', onWindowPointerMove, true);
    window.removeEventListener('pointerup', onWindowPointerUp, true);
    window.removeEventListener('pointercancel', onWindowPointerCancel, true);
    window.removeEventListener('keydown', onAltChange, true);
    window.removeEventListener('keyup', onAltChange, true);
  };
}
