/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolApproval } from './ToolApproval';
import { focusSession } from '../../lib/terminal-registry';
import { PassthroughPaneIdContext, WallActionsContext } from './wall-context';
import { stubWallActions } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PENDING = {
  name: 'dev', run: 'pnpm dev', path: '/repo/dormouse.yml', projectRoot: '/repo',
  upstreamUrl: 'https://example.com/repo', minimized: false,
};

let root: Root;
let container: HTMLDivElement;
const onResolve = vi.fn();
beforeEach(() => {
  onResolve.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (pending: Record<string, unknown>) =>
  act(() => root.render(<ToolApproval id="t" title="Pending Tool" params={{ toolPending: pending }} onResolve={onResolve} />));
const buttons = () => [...container.querySelectorAll('button')].map(button => button.textContent);

// A program can raise it, so it never takes the keyboard from elsewhere, and no
// key but Esc answers it: a grant is pressed only once Tab reaches it.
describe('its keyboard', () => {
  const actions = stubWallActions();
  const renderIn = (passthroughPaneId: string | null) => act(() => root.render(
    <WallActionsContext.Provider value={actions}>
      <PassthroughPaneIdContext.Provider value={passthroughPaneId}>
        <ToolApproval id="t" title="Pending Tool" params={{ toolPending: PENDING }} onResolve={onResolve} />
      </PassthroughPaneIdContext.Provider>
    </WallActionsContext.Provider>,
  ));
  const prompt = () => container.querySelector<HTMLElement>('[data-pane-dialog]');
  const press = (key: string) => act(() => {
    for (const type of ['keydown', 'keyup']) document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
  });

  it('takes the focus on itself, never a grant, only in the pane the user is in', () => {
    renderIn('another-pane');
    expect(document.activeElement).toBe(document.body);
    renderIn('t');
    expect(document.activeElement).toBe(prompt());
  });

  it('leaves focus that something else holds, until the Wall enters its pane', () => {
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    renderIn('t');
    expect(document.activeElement).toBe(field);
    act(() => focusSession('t', true));
    expect(document.activeElement).toBe(prompt());
    field.remove();
  });

  it('answers Esc alone, declining', () => {
    renderIn('t');
    for (const key of ['Enter', ' ', '1', '2']) press(key);
    expect(onResolve).not.toHaveBeenCalled();
    press('Escape');
    expect(onResolve).toHaveBeenCalledExactlyOnceWith('t', 'decline');
  });

  it('enters its pane on a press', () => {
    renderIn(null);
    act(() => prompt()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(actions.onClickPanel).toHaveBeenCalledWith('t');
  });
});

it('offers both grants for a Tool it can show as it is', () => {
  render(PENDING);
  expect(container.textContent).toContain('pnpm dev');
  expect(buttons()).toEqual(['Always allow for upstream https://example.com/repo', 'Always allow for folder /repo', 'Disallow and close']);
});

// What the host refuses, the prompt never offers to grant: a control would act
// as an editing key once typed.
it.each([
  ['run', 'echo "\u007fhi; touch pwned #"'],
  ['name', 'd\u0015ev'],
  ['projectRoot', '/re\u009bpo'],
  ['path', '/repo/\ndormouse.yml'],
  ['upstreamUrl', 'https://example.com/\u001brepo'],
])('offers no grant when its %s carries a control', (field, value) => {
  render({ ...PENDING, [field]: value });
  expect(buttons()).toEqual(['Disallow and close']);
  expect(container.textContent).not.toContain(value);
  act(() => container.querySelector('button')!.click());
  expect(onResolve).toHaveBeenCalledWith('t', 'decline');
});

// A format character a path or argument carries is shown as its escape, so the
// text read is the text there, and the grant is still offered.
it('shows every format character escaped, grants included', () => {
  render({ ...PENDING, run: 'view /\u0631\u200cx/a\u202eb', projectRoot: '/\u0631\u200cx', path: '/\u0631\u200cx/dormouse.yml', upstreamUrl: 'https://example.com/\u2067r' });
  expect(container.textContent).not.toMatch(/[\u200c\u202e\u2067]/);
  expect(container.textContent).toContain('view /\u0631\\u200cx/a\\u202eb');
  expect(buttons()).toEqual(['Always allow for upstream https://example.com/\\u2067r', 'Always allow for folder /\u0631\\u200cx', 'Disallow and close']);
});

it('shows a relayed error with its hidden characters escaped', () => {
  render({ ...PENDING, error: 'tools.x\u202eyz: failed' });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('tools.x\\u202eyz: failed');
});
