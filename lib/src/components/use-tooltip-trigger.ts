import { useEffect, useRef, type FocusEvent, type MouseEvent } from 'react';
import { cfg } from '../cfg';

/** How long after one tooltip hides the next shows at once, as the pointer crosses neighbouring triggers. */
const WARM_MS = 500;
let hiddenAt = -Infinity;

/**
 * A trigger's handlers for its tooltip: the pointer shows it after
 * `cfg.overlays.tooltipDelayMs`, or at once just after another hid; focus shows
 * it at once. Leaving, blurring, or `hide` closes it.
 */
export function useTooltipTrigger<T extends HTMLElement>(open: (trigger: T) => void, close: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (trigger: T) => {
    clearTimeout(timer.current);
    shown.current = true;
    open(trigger);
  };
  const hide = () => {
    clearTimeout(timer.current);
    if (shown.current) hiddenAt = performance.now();
    shown.current = false;
    close();
  };
  return {
    onMouseEnter: (event: MouseEvent<T>) => {
      const trigger = event.currentTarget;
      const delay = performance.now() - hiddenAt < WARM_MS ? 0 : cfg.overlays.tooltipDelayMs;
      clearTimeout(timer.current);
      if (delay) timer.current = setTimeout(() => show(trigger), delay);
      else show(trigger);
    },
    onMouseLeave: hide,
    onFocus: (event: FocusEvent<T>) => show(event.currentTarget),
    onBlur: hide,
    hide,
  };
}
