import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/** Closes what it guards, or returns false when that is not shown, passing the
 *  Escape to the layer below. */
export type EscapeLayer = () => boolean | void;

/**
 * What a dialog's Escape closes before the dialog itself: an open menu or an
 * inline confirm inside it, latest last. `ModalFrame`'s Escape listener stops
 * the key before anything inside the dialog hears it, so it asks here first
 * (`escapeTopLayer`), then its `onEscape`. Outside a dialog there is no stack,
 * and a menu answers Escape itself.
 */
export const EscapeLayers = createContext<EscapeLayer[] | null>(null);

/** While `active`, the enclosing dialog's Escape runs `close` instead. */
export function useEscapeLayer(active: boolean, close: EscapeLayer): void {
  const layers = useContext(EscapeLayers);
  useEffect(() => {
    if (!active || !layers) return;
    layers.push(close);
    return () => {
      layers.splice(layers.lastIndexOf(close), 1);
    };
  }, [active, close, layers]);
}

/** Close the latest shown layer, returning whether there was one. */
export function escapeTopLayer(layers: EscapeLayer[]): boolean {
  for (let index = layers.length - 1; index >= 0; index--) if (layers[index]!() !== false) return true;
  return false;
}

/**
 * A second step swapped in for the button that asked for it (Disconnect,
 * Revoke, Turn off). `asking` is what is being confirmed, or null. The safe
 * choice takes focus as the step appears (`safeRef`), a dialog's Escape cancels
 * the step before the dialog, and a cancel hands focus back to the asking
 * button as it returns (`askRef`).
 */
export function useConfirmStep<T = true>() {
  const [asking, setAsking] = useState<T | null>(null);
  const cancelled = useRef(false);
  const cancel = useCallback(() => {
    cancelled.current = true;
    setAsking(null);
  }, []);
  const safe = useRef<HTMLElement | null>(null);
  // A confirm a Settings search has hidden passes the dialog's Escape on.
  const escape = useCallback(() => {
    if (safe.current?.closest('[hidden]')) return false;
    cancel();
    return true;
  }, [cancel]);
  useEscapeLayer(asking !== null, escape);
  const safeRef = useCallback((element: HTMLElement | null) => {
    safe.current = element;
    element?.focus();
  }, []);
  const askRef = useCallback((element: HTMLElement | null) => {
    if (!element || !cancelled.current) return;
    cancelled.current = false;
    element.focus();
  }, []);
  return { asking, ask: setAsking, done: () => setAsking(null), cancel, askRef, safeRef };
}
