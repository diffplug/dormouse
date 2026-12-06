/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SurfaceCloseResult } from 'remote-lib-common';
import { MobileCloseDialog } from '../../components/MobileCloseDialog';
import { useSurfaceClose, type SurfaceCloseSession } from './use-surface-close';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let close: (id: string) => void;
let closingId: string | null;

function Harness({ session }: { session: SurfaceCloseSession }) {
  const result = useSurfaceClose(session);
  close = result.close;
  closingId = result.closing;
  return result.dialog ? <MobileCloseDialog state={result.dialog} /> : null;
}

/** A session answering these, in order, and recording what it was asked. */
function sessionAnswering(...answers: SurfaceCloseResult[]) {
  const asked: unknown[] = [];
  const session: SurfaceCloseSession = {
    request: vi.fn(async (_method: string, params?: unknown) => {
      asked.push(structuredClone(params));
      return answers.shift();
    }) as SurfaceCloseSession['request'],
  };
  return { session, asked };
}

const key = async (init: KeyboardEventInit) => {
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })));
  await tick();
};
const tick = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve); }));
const dialogTitle = () => document.querySelector('#mobile-close-title')?.textContent ?? null;
const press = async (label: string | RegExp) => {
  const button = [...document.querySelectorAll('button')].find((b) => {
    // Less the hint of the key that answers it.
    const name = (b.getAttribute('aria-label') ?? b.textContent ?? '').replace(/^\[[^\]]+\] /, '');
    return typeof label === 'string' ? name === label : label.test(name);
  });
  if (!button) throw new Error(`no button ${String(label)}`);
  await act(async () => button.click());
  await tick();
};

async function start(session: SurfaceCloseSession) {
  await act(async () => root.render(<Harness session={session} />));
  await act(async () => close('surface:1'));
  await tick();
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  container.remove();
});

describe('useSurfaceClose', () => {
  it('asks nothing when the computer closes at once', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'closed' });
    await start(session);
    expect(asked).toEqual([{ surfaceId: 'surface:1' }]);
    expect(dialogTitle()).toBeNull();
  });

  it('confirms with a tapped letter, in the desktop\'s words, then sends the consent', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'confirm' }, { outcome: 'closed' });
    await start(session);
    expect(dialogTitle()).toBe('Confirm kill');
    expect(document.body.textContent).toMatch(/Tap or type [a-z] to confirm/);
    expect(document.querySelector('[aria-label^="Confirm with"]')?.textContent).not.toMatch(/[xku]/);
    await press(/^Confirm with/);
    expect(asked).toEqual([{ surfaceId: 'surface:1' }, { surfaceId: 'surface:1', confirmed: true }]);
    expect(dialogTitle()).toBeNull();
  });

  it('sends nothing more on Cancel', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'confirm' });
    await start(session);
    await press('Cancel');
    expect(asked).toHaveLength(1);
    expect(dialogTitle()).toBeNull();
  });

  it('carries each consent onto the next ask, the unsaved choice after the confirmation', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'confirm' }, { outcome: 'unsaved', label: 'notes.md' }, { outcome: 'closed' });
    await start(session);
    await press(/^Confirm with/);
    expect(dialogTitle()).toBe('Save changes?');
    expect(document.body.textContent).toContain('notes.md');
    await press('Discard');
    expect(asked[2]).toEqual({ surfaceId: 'surface:1', confirmed: true, unsaved: 'discard' });
  });

  it('takes the letter typed, as the desktop does, then the unsaved choice\'s number, starting on Save', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'confirm' }, { outcome: 'unsaved', label: 'notes.md' }, { outcome: 'closed' });
    await start(session);
    const char = document.querySelector('[aria-label^="Confirm with"]')!.textContent!;
    await key({ key: char === 'z' ? 'y' : 'z' });
    await key({ key: char, metaKey: true });
    expect(asked).toHaveLength(1);
    await key({ key: char.toUpperCase(), shiftKey: true });
    expect(dialogTitle()).toBe('Save changes?');
    expect(document.activeElement?.textContent).toBe('[1] Save');
    await key({ key: '2' });
    expect(asked[2]).toEqual({ surfaceId: 'surface:1', confirmed: true, unsaved: 'discard' });
    expect(dialogTitle()).toBeNull();
  });

  it('saves on 1', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'unsaved', label: 'notes.md' }, { outcome: 'closed' });
    await start(session);
    await key({ key: '1' });
    expect(asked[1]).toEqual({ surfaceId: 'surface:1', unsaved: 'save' });
  });

  it('cancels on a tap outside, but not on a double-tap\'s second tap landing there', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { session, asked } = sessionAnswering({ outcome: 'confirm' });
    await start(session);
    const tapOutside = async () => {
      const overlay = document.querySelector('[role="dialog"]')!.parentElement!;
      await act(async () => {
        overlay.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        overlay.click();
      });
      await tick();
    };
    now += 200;
    await tapOutside();
    expect(dialogTitle()).toBe('Confirm kill');
    now += 400;
    await tapOutside();
    expect(dialogTitle()).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('shows the computer\'s refusal as it reads, and can close again after', async () => {
    const { session } = sessionAnswering({ outcome: 'refused', message: 'This terminal is already closing' }, { outcome: 'closed' });
    await start(session);
    expect(document.body.textContent).toContain('This terminal is already closing');
    await press('OK');
    expect(dialogTitle()).toBeNull();
    await act(async () => close('surface:1'));
    await tick();
    expect(session.request).toHaveBeenCalledTimes(2);
  });

  it('shows a failed request as a refusal', async () => {
    const session: SurfaceCloseSession = { request: vi.fn(async () => { throw new Error('session ended'); }) as SurfaceCloseSession['request'] };
    await start(session);
    expect(document.body.textContent).toContain('session ended');
  });

  it('asks the computer first, whose unsaved answer covers the phone\'s own page, and saves through it', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'unsaved', label: 'notes.md' }, { outcome: 'closed' });
    await start(session);
    expect(asked).toEqual([{ surfaceId: 'surface:1' }]);
    expect(dialogTitle()).toBe('Save changes?');
    expect(document.body.textContent).toContain('notes.md');
    await press('Save');
    expect(asked[1]).toEqual({ surfaceId: 'surface:1', unsaved: 'save' });
    expect(dialogTitle()).toBeNull();
  });

  it('names the Surface it is closing until the close ends, however it ends', async () => {
    const { session } = sessionAnswering({ outcome: 'confirm' }, { outcome: 'closed' });
    await start(session);
    expect(closingId).toBe('surface:1');
    await press(/^Confirm with/);
    expect(closingId).toBeNull();
    const refusing = sessionAnswering({ outcome: 'refused', message: 'no' });
    await start(refusing.session);
    expect(closingId).toBe('surface:1');
    await press('OK');
    expect(closingId).toBeNull();
  });

  it('goes with the wall, leaving nothing whose answer would reach the next Burrow', async () => {
    const { session, asked } = sessionAnswering({ outcome: 'unsaved', label: 'notes.md' }, { outcome: 'closed' });
    await start(session);
    expect(dialogTitle()).toBe('Save changes?');
    await act(async () => root.render(null));
    await tick();
    expect(dialogTitle()).toBeNull();
    expect(asked).toHaveLength(1);
  });
});
