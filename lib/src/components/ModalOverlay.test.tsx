/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY_EDITOR_Z_INDEX, MODAL_LAYERS, ModalChoiceButton, ModalFrame, SELECTION_RING_Z_INDEX } from './design';
import { MobileCloseDialog } from './MobileCloseDialog';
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

// Pocket's Save changes? under another critical dialog: one `1` must not answer both.
it("leaves a choice's key to the topmost modal over Pocket's close dialog", () => {
  const save = vi.fn();
  const top = vi.fn();
  act(() => root.render(<>
    <MobileCloseDialog state={{ kind: 'unsaved', labels: ['notes.md'], onSave: save, onDiscard() {}, onCancel() {} }} />
    <ModalFrame titleId="top" layer="critical"><h2 id="top">Top</h2><ModalChoiceButton choiceKey="1" onClick={top}>One</ModalChoiceButton></ModalFrame>
  </>));
  for (const type of ['keydown', 'keyup']) act(() => document.body.dispatchEvent(new KeyboardEvent(type, { key: '1', code: 'Digit1', bubbles: true, cancelable: true })));
  expect(top).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

// A modal under this one may listen after it and be the top by then: between
// two listeners of a real key the browser runs a microtask checkpoint, where
// React can unmount the modal the key just closed.
it.each(['Escape', '1'])('keeps the %s key it answers from every later window listener', (key) => {
  const later = vi.fn();
  act(() => root.render(<ModalFrame titleId="title" onEscape={() => {}}>
    <h2 id="title">Title</h2><ModalChoiceButton choiceKey="1">One</ModalChoiceButton>
  </ModalFrame>));
  window.addEventListener('keydown', later, true);
  try {
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    expect(later).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('keydown', later, true);
  }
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
  // A key held from before the dialog opened.
  expect(press(dialog, '1', { repeat: true })).toBe(false);
  expect(chose).not.toHaveBeenCalled();
  expect(press(dialog, '2')).toBe(true);
  expect(press(dialog, '1')).toBe(true);
  expect(chose).toHaveBeenCalledExactlyOnceWith(1);
});

// A choice acts on its key's release, which would reach the terminal the closing dialog refocuses.
it("acts on a choice's release, keeping that release, and only that one, from its target", () => {
  const chose = vi.fn();
  act(() => root.render(<ModalFrame titleId="title"><h2 id="title">Title</h2>
    <ModalChoiceButton choiceKey="1" onClick={() => { chose(); root.render(null); }}>One</ModalChoiceButton>
  </ModalFrame>));
  act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', bubbles: true, cancelable: true })));
  expect(chose).not.toHaveBeenCalled();
  expect(document.querySelector('[data-modal-key="1"]')!.hasAttribute('data-key-pressed')).toBe(true);
  const released: string[] = [];
  const terminal = document.body.appendChild(document.createElement('textarea'));
  terminal.addEventListener('keyup', (event) => released.push(event.code));
  const release = (code: string) => act(() => { terminal.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true })); });
  release('Digit2');
  expect(chose).not.toHaveBeenCalled();
  release('Digit1');
  expect(chose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(released).toEqual(['Digit2']);
  terminal.remove();
});

// The browser presses whatever has the focus on each auto-repeat Enter: here,
// the default of a dialog the first press opened.
it('cancels a held Enter or Space on a control, but not in a text field', () => {
  act(() => root.render(<ModalFrame titleId="title"><h2 id="title">Title</h2><button>Go</button><textarea /></ModalFrame>));
  const press = (target: Element, key: string, repeat: boolean) => {
    const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
    act(() => target.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const go = document.querySelector('[role="dialog"] button')!;
  expect(press(go, 'Enter', false)).toBe(false);
  expect(press(go, 'Enter', true)).toBe(true);
  expect(press(go, ' ', true)).toBe(true);
  expect(press(document.querySelector('[role="dialog"] textarea')!, 'Enter', true)).toBe(false);
});

// A held choice key repeats into whatever has the focus; it drops on Escape or a lost release.
it("keeps a held choice's repeats from the terminal, and drops the choice on Escape or a lost release", () => {
  const terminal = document.body.appendChild(document.createElement('textarea'));
  const seen: string[] = [];
  terminal.addEventListener('keydown', (event) => seen.push(event.repeat ? 'repeat' : 'fresh'));
  const chose = vi.fn();
  const press = () => {
    act(() => root.render(<ModalFrame titleId="title" onEscape={() => root.render(null)}><h2 id="title">Title</h2>
      <ModalChoiceButton choiceKey="1" onClick={() => { chose(); root.render(null); }}>One</ModalChoiceButton>
    </ModalFrame>));
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', bubbles: true, cancelable: true })));
  };
  const type = (repeat: boolean) => act(() => terminal.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', repeat, bubbles: true, cancelable: true })));
  const release = () => act(() => { terminal.dispatchEvent(new KeyboardEvent('keyup', { key: '1', code: 'Digit1', bubbles: true })); });
  press();
  type(true);
  type(true);
  expect(seen).toEqual([]);
  release();
  expect(chose).toHaveBeenCalledOnce();
  type(false);
  type(true);
  expect(seen).toEqual(['fresh', 'repeat']);
  // Escape lets the choice go and leaves the dialog open; so does losing the window.
  press();
  const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
  act(() => { document.body.dispatchEvent(escape); });
  expect(escape.defaultPrevented).toBe(true);
  release();
  press();
  act(() => window.dispatchEvent(new Event('blur')));
  release();
  expect(chose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.querySelector('[data-key-pressed]')).toBeNull();
  terminal.remove();
});

// Esc, or Enter on its focused Cancel, closes a link dialog and the terminal
// takes the focus back while the key is still down.
it('keeps whatever key closed it from the terminal until released, but not a key let go before', () => {
  const terminal = document.body.appendChild(document.createElement('textarea'));
  const seen: string[] = [];
  terminal.addEventListener('keydown', (event) => seen.push(`${event.key}${event.repeat ? ' repeat' : ''}`));
  terminal.addEventListener('keyup', (event) => seen.push(`${event.key} up`));
  const open = () => act(() => root.render(<ModalFrame titleId="title" onEscape={() => root.render(null)}><h2 id="title">Title</h2>
    <button onClick={() => root.render(null)}>Cancel</button>
  </ModalFrame>));
  const key = (target: Element, type: string, key: string, repeat = false) =>
    act(() => target.dispatchEvent(new KeyboardEvent(type, { key, code: key, repeat, bubbles: true, cancelable: true })));
  open();
  key(document.body, 'keydown', 'Escape');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  key(terminal, 'keydown', 'Escape', true);
  key(terminal, 'keyup', 'Escape');
  expect(seen).toEqual([]);
  // A browser presses the focused button on Enter's keydown.
  open();
  const cancel = document.querySelector<HTMLButtonElement>('[role="dialog"] button')!;
  key(cancel, 'keydown', 'Enter');
  act(() => cancel.click());
  key(terminal, 'keydown', 'Enter', true);
  key(terminal, 'keyup', 'Enter');
  expect(seen).toEqual([]);
  open();
  key(document.body, 'keydown', 'a');
  key(document.body, 'keyup', 'a');
  act(() => document.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
  key(terminal, 'keydown', 'a');
  key(terminal, 'keyup', 'a');
  expect(seen).toEqual(['a', 'a up']);
  terminal.remove();
});

// A key with no code (a virtual keyboard's) shares that empty code with every other.
it('records no held key for a choice whose key names no code', () => {
  act(() => root.render(<ModalFrame titleId="title"><h2 id="title">Title</h2>
    <ModalChoiceButton choiceKey="1" onClick={() => root.render(null)}>One</ModalChoiceButton>
  </ModalFrame>));
  act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true })));
  const held = new KeyboardEvent('keydown', { key: 'a', repeat: true, bubbles: true, cancelable: true });
  act(() => document.body.dispatchEvent(held));
  expect(held.defaultPrevented).toBe(false);
});

// Save changes? (critical) can be up when a Tool's link question (default layer) arrives.
it('leaves keys and focus to the modal drawn on top, not the one mounted last', () => {
  const closeCritical = vi.fn();
  const closeUnder = vi.fn();
  act(() => root.render(<ModalFrame titleId="critical" layer="critical" onEscape={closeCritical}><h2 id="critical">Critical</h2><button>Keep</button></ModalFrame>));
  const keep = document.querySelector('button')!;
  keep.focus();
  const underFocus = { current: null as HTMLButtonElement | null };
  act(() => root.render(<>
    <ModalFrame titleId="critical" layer="critical" onEscape={closeCritical}><h2 id="critical">Critical</h2><button>Keep</button></ModalFrame>
    <ModalFrame titleId="under" initialFocusRef={underFocus} onEscape={closeUnder}><h2 id="under">Under</h2><button ref={underFocus}>Under</button></ModalFrame>
  </>));
  expect(document.activeElement).toBe(keep);
  act(() => keep.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(closeCritical).toHaveBeenCalledOnce();
  expect(closeUnder).not.toHaveBeenCalled();
});
