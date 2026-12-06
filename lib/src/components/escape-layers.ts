import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

type Layer = () => void;

/**
 * What a dialog's Escape closes before the dialog itself: an open menu or an
 * inline confirm inside it, latest last. `ModalFrame`'s Escape listener stops
 * the key before anything inside the dialog hears it, so the dialog's
 * `onEscape` asks here first (`escapeTopLayer`). Outside a dialog there is no
 * stack, and a menu answers Escape itself.
 */
export const EscapeLayers = createContext<Layer[] | null>(null);

/** While `active`, the enclosing dialog's Escape runs `close` instead. */
export function useEscapeLayer(active: boolean, close: Layer): void {
  const layers = useContext(EscapeLayers);
  useEffect(() => {
    if (!active || !layers) return;
    layers.push(close);
    return () => {
      layers.splice(layers.lastIndexOf(close), 1);
    };
  }, [active, close, layers]);
}

/** Close the latest layer, returning whether there was one. */
export function escapeTopLayer(layers: Layer[]): boolean {
  const top = layers[layers.length - 1];
  top?.();
  return !!top;
}

const focusOnMount = (element: HTMLElement | null) => element?.focus();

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
  useEscapeLayer(asking !== null, cancel);
  const askRef = useCallback((element: HTMLElement | null) => {
    if (!element || !cancelled.current) return;
    cancelled.current = false;
    element.focus();
  }, []);
  return { asking, ask: setAsking, done: () => setAsking(null), cancel, askRef, safeRef: focusOnMount };
}
