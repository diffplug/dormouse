/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY_EDITOR_Z_INDEX, MODAL_LAYERS, ModalChoiceButton, ModalFrame, SELECTION_RING_Z_INDEX } from './design';
import { ensureResizeObserver } from './wall/wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let workspace: HTMLDivElement;
beforeEach(() => {
  ensureResizeObserver();
  // Stands in for the active Workspace: its own stacking context, which the
  // body-level selection ring paints above (docs/specs/layout.md → "Selection
  // overlay").
  workspace = document.createElement('div');
  workspace.style.position = 'relative';
  workspace.style.zIndex = '10';
  document.body.append(workspace);
  root = createRoot(workspace);
});
afterEach(() => {
  act(() => root.unmount());
  workspace.remove();
});

describe('ModalOverlay', () => {
  // Both share body's stacking context, so only the value keeps a modal above
  // the ring; insertion order must not be what does it.
  it('stacks every modal layer above the selection ring', () => {
    expect(Math.min(...Object.values(MODAL_LAYERS))).toBeGreaterThan(SELECTION_RING_Z_INDEX);
  });

  it('stacks the copy editor between the ring and every modal layer', () => {
    expect(COPY_EDITOR_Z_INDEX).toBeGreaterThan(SELECTION_RING_Z_INDEX);
    expect(Math.min(...Object.values(MODAL_LAYERS))).toBeGreaterThan(COPY_EDITOR_Z_INDEX);
  });

  it('renders into document.body, outside the stacking context that rendered it', () => {
    act(() => root.render(<ModalFrame titleId="t"><h2 id="t">Title</h2></ModalFrame>));
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(workspace.contains(dialog)).toBe(false);
    expect(dialog.parentElement!.parentElement).toBe(document.body);

    act(() => root.render(null));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});


it.each([{ isComposing: true }, { keyCode: 229 }])('leaves modal Escape and Tab to IME input with %j', imeState => {
  const onEscape = vi.fn();
  act(() => root.render(<ModalFrame titleId="title" onEscape={onEscape}>
    <h2 id="title">Title</h2><input /><button>Action</button>
  </ModalFrame>));
  const dialog = document.querySelector('[role="dialog"]')!;
  const input = dialog.querySelector('input')!;
  input.focus();
  for (const key of ['Tab', 'Escape']) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...imeState });
    act(() => input.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(onEscape).not.toHaveBeenCalled();
  }
  act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(dialog.querySelector('button'));
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(onEscape).toHaveBeenCalledOnce();
});

// The pairing modal opens over Settings; one Escape must not answer both.
it('leaves Escape and Tab to the topmost of two stacked modals', () => {
  const closeUnder = vi.fn();
  const closeTop = vi.fn();
  act(() => root.render(<>
    <ModalFrame titleId="under" onEscape={() => closeUnder()}><h2 id="under">Under</h2><button>Under action</button></ModalFrame>
    <ModalFrame titleId="top" onEscape={closeTop}><h2 id="top">Top</h2><button>Top one</button><button>Top two</button></ModalFrame>
  </>));
  const [under, top] = document.querySelectorAll('[role="dialog"]');
  const [first, second] = top.querySelectorAll('button');
  first.focus();
  act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(second);
  act(() => second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(closeTop).toHaveBeenCalledOnce();
  expect(closeUnder).not.toHaveBeenCalled();
  expect(under.querySelector('button')).not.toBe(document.activeElement);
});

it('presses the choice a bare key names, but not a disabled one, nor from a text field or with a modifier', () => {
  const chose = vi.fn();
  act(() => root.render(<ModalFrame titleId="title">
    <h2 id="title">Title</h2><input />
    <ModalChoiceButton choiceKey="1" onClick={() => chose(1)}>One</ModalChoiceButton>
    <ModalChoiceButton choiceKey="2" disabled onClick={() => chose(2)}>Two</ModalChoiceButton>
  </ModalFrame>));
  const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    act(() => target.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(press(dialog.querySelector('input')!, '1')).toBe(false);
  expect(press(dialog, '1', { metaKey: true })).toBe(false);
  expect(chose).not.toHaveBeenCalled();
  expect(press(dialog, '2')).toBe(true);
  expect(press(dialog, '1')).toBe(true);
  expect(chose).toHaveBeenCalledExactlyOnceWith(1);
});
