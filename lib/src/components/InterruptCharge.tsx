import { useLayoutEffect, useRef } from 'react';
import type { SurfaceKind } from 'dor/commands/types';
import { INTERRUPT_PRESSES, INTERRUPT_WINDOW_MS, type InterruptCharge } from './wall/interrupt-charge';
import { resolvePaneElement } from './wall/resolve-pane-element';
import { ModalOverlay, ModalSurface, Shortcut } from './design';
import { motionIsInstant } from '../lib/ui-geometry';

const OUTCOME: Record<SurfaceKind, string> = {
  terminal: 'interrupt',
  tool: 'stop Tool → terminal',
  browser: 'close browser → terminal',
};

/**
 * The interrupt gesture's charge over its pane (`docs/specs/layout.md` ->
 * "Interrupt gesture"): each press fills a step, then the bar drains to empty
 * over the window, when the charge lapses. Passive: no focus, no pointer.
 */
export function InterruptChargeModal({ count, kind, targetElement }: {
  count: number;
  kind: SurfaceKind;
  targetElement?: HTMLElement | null;
}) {
  return (
    <ModalOverlay targetElement={targetElement} backdrop="standard" className="pointer-events-none" aria-hidden>
      <ModalSurface padding="spacious" align="center" data-interrupt-charge={count}>
        <div className="flex items-center gap-3">
          <Shortcut>^C</Shortcut>
          <DrainBar count={count} />
          <span className="text-sm text-muted tabular-nums">{count}/{INTERRUPT_PRESSES}</span>
        </div>
        <div className="mt-2 text-sm text-foreground">{OUTCOME[kind]}</div>
      </ModalSurface>
    </ModalOverlay>
  );
}

/** One CSS transition per press, so nothing renders per frame. */
function DrainBar({ count }: { count: number }) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    element.style.transition = 'none';
    element.style.transform = `scaleX(${count / INTERRUPT_PRESSES})`;
    // Still when motion is off, so it reads as the steps alone.
    if (motionIsInstant()) return;
    void element.offsetWidth;
    element.style.transition = `transform ${INTERRUPT_WINDOW_MS}ms linear`;
    element.style.transform = 'scaleX(0)';
  }, [count]);
  return (
    <div className="h-1.5 w-32 overflow-hidden rounded-full bg-error/20">
      <div ref={bar} className="h-full origin-left bg-error" />
    </div>
  );
}

export function InterruptChargeOverlay({ charge, kind, paneElements }: {
  charge: InterruptCharge;
  kind: SurfaceKind;
  paneElements: Map<string, HTMLElement>;
}) {
  return <InterruptChargeModal count={charge.count} kind={kind} targetElement={resolvePaneElement(paneElements.get(charge.id))} />;
}
