import { useContext, useEffect, useRef } from 'react';
import '@xterm/xterm/css/xterm.css';
import {
  getOrCreateTerminal,
  mountElement,
  mountRenderer,
  unmountElement,
  refitSession,
  focusSession,
} from '../lib/terminal-registry';
import { SelectionOverlay } from './SelectionOverlay';
import { CopyEditor } from './CopyEditor';
import { MouseOverrideBanner } from './wall/MouseOverrideBanner';
import { SizeHoldStrip } from './wall/SizeHoldStrip';
import { getSizeHolds, subscribeToSizeHolds } from '../lib/size-hold-store';
import { TERMINAL_BOTTOM_RADIUS_CLASS } from './design';
import { TerminalResizeContext, WorkspaceShownContext, WorkspaceVisibleContext } from './wall/wall-context';

interface TerminalPaneProps {
  id: string;
  isFocused?: boolean;
}

// Outside layout motion, coalesce continuous container/window resizes to their
// resting size. Animation completion itself fits immediately through the coordinator.
const REFIT_DEBOUNCE_MS = 150;

/**
 * Thin mount point for a terminal. The actual xterm.js instance lives in the
 * terminal registry and persists across React mount/unmount cycles (reparenting,
 * minimize/reattach, row moves). This component just mounts/unmounts the
 * terminal's persistent DOM element to its container.
 */
export function TerminalPane({ id, isFocused = true }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const resize = useContext(TerminalResizeContext);
  const workspaceShown = useContext(WorkspaceShownContext);
  const workspaceVisible = useContext(WorkspaceVisibleContext) ?? workspaceShown;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    getOrCreateTerminal(id);
    // A hidden Workspace's terminal is minimized: the Session and PTY exist, but
    // the element stays detached so xterm stops rasterizing and holds no GL
    // context (docs/specs/layout.md → "Workspaces"). Showing it re-runs this
    // effect, and the reattach fit finds the box the hidden Wall kept.
    if (!workspaceVisible) return;
    mountElement(id, container);
    // The one fit path, whatever wakes it: the layout coordinator when it has painted
    // committed geometry, a debounced container resize otherwise. Both drop a pending
    // fit, so a settled layout never also fits on the timer behind it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: ReturnType<typeof setTimeout> | undefined;
    const fit = () => {
      clearTimeout(timer);
      clearTimeout(wake);
      if (!container.isConnected || (resize && !resize.canFit(id))) return;
      // A remote session holds this pane's size: its box is not the authority
      // until the last hold goes (docs/specs/remote-api.md → "Size authority").
      if (getSizeHolds(id).length === 0) {
        const { width, height } = container.getBoundingClientRect();
        if (width === 0 || height === 0) return;
        refitSession(id);
      }
      // GPU only on the settled grid: in Chromium with TreesInViz, a WebGL canvas
      // created at the default grid and resized by this first fit leaves every other
      // terminal canvas blank until an unrelated DOM change. So the fit is already on
      // the GPU cell, and runs again only if this mount ends up on the DOM renderer.
      mountRenderer(id, container, fit);
    };
    // The coordinator may wake fitting inside an animation-frame callback: fit from a
    // task of its own instead. In Chromium with TreesInViz, an entering pane's first
    // resize inside that callback blanks every other WebGL terminal canvas for 0.1-2s.
    const wakeFit = () => {
      clearTimeout(wake);
      wake = setTimeout(fit, 0);
    };
    // Released by its last holder: re-fit to the box through the same guarded path.
    let held = getSizeHolds(id).length > 0;
    const unsubscribeHold = subscribeToSizeHolds(() => {
      const holding = getSizeHolds(id).length > 0;
      if (held && !holding) fit();
      held = holding;
    });
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(fit, REFIT_DEBOUNCE_MS);
    });
    observer.observe(container);
    const unsubscribe = resize?.subscribe(wakeFit);
    wakeFit();

    return () => {
      observer.disconnect();
      unsubscribe?.();
      unsubscribeHold();
      clearTimeout(wake);
      clearTimeout(timer);
      unmountElement(id, container);
    };
  }, [id, resize, workspaceVisible]);

  useEffect(() => {
    // A Tool's browser can retain its focus handle until its exit effect runs.
    // This mount owns the terminal capability, including during that transition.
    focusSession(id, isFocused, 'terminal');
  }, [id, isFocused]);

  return (
    <div ref={containerRef} className={`relative h-full w-full overflow-hidden bg-terminal-bg ${TERMINAL_BOTTOM_RADIUS_CLASS}`}>
      <SelectionOverlay terminalId={id} />
      <CopyEditor terminalId={id} />
      <MouseOverrideBanner terminalId={id} />
      <SizeHoldStrip terminalId={id} />
    </div>
  );
}
