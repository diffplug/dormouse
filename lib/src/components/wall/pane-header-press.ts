import { useContext, useRef, type MouseEvent } from 'react';
import { WallActionsContext } from './wall-context';

/** Where a press never begins a keep: a header control, or an open editor. */
const HEADER_CONTROLS = 'button, input';

/**
 * A press on a Pane header selects and enters its pane. A right press does so
 * from any part of the header's own DOM but an editor, before a control or the
 * title's rename guard can stop it, so the context it opens has a selected pane
 * to hand the keyboard back to.
 *
 * Double-clicking a preview slot's Pane header keeps it, as double-clicking a
 * VS Code preview tab does (`docs/specs/layout.md` -> Pane header). The burst's
 * first press decides: inside the header's own DOM (a portaled popup bubbles
 * here only through React) and off its controls, so a double-click inside an
 * open rename selects a word as usual. Spread the result on the header's root.
 */
export function usePaneHeaderPress(id: string, preview = false) {
  const actions = useContext(WallActionsContext);
  const armed = useRef(false);
  return {
    onMouseDownCapture: (event: MouseEvent<HTMLElement>) => {
      const target = event.target as Element;
      const inside = event.currentTarget.contains(target);
      if (event.button === 2 && inside && !target.closest('input')) actions.onClickPanel(id);
      if (event.detail > 1) return;
      armed.current = inside && !target.closest(HEADER_CONTROLS);
    },
    onMouseDown: (event: MouseEvent<HTMLElement>) => { if (event.button !== 2) actions.onClickPanel(id); },
    onDoubleClick: () => {
      if (preview && armed.current) actions.onPinPreview?.(id);
    },
  };
}
