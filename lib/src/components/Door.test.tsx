/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Door } from './Door';

/** Exact class tokens: `animate-alarm-pulse` is a prefix of the burst class. */
function classes(el: Element | null | undefined): string[] {
  return el?.className.split(/\s+/).filter(Boolean) ?? [];
}

const EPISODE = { id: 'episode-1', startedAt: Date.now() };

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('Door alarm state', () => {
  it('rings with an inset ring and no label until the speech sink acts', () => {
    act(() => root.render(
      <Door title="build-server" status="ALERT_RINGING" todo episode={EPISODE} />,
    ));

    const door = container.querySelector<HTMLElement>('[data-alert-ring-state="ringing"]');
    expect(door?.className).not.toContain('bg-alarm-vs-door');
    expect(door?.textContent).not.toContain('SPEAKING');
    expect(door?.getAttribute('aria-label')).toBe('build-server, needs attention');
    // The ring is the treatment, so it carries the bounded arrival burst.
    const ring = door?.querySelector<HTMLElement>('[data-alert-ring-inset="door"]');
    expect(classes(ring)).toContain('motion-safe:animate-alarm-pulse-burst');
  });

  /** The burst rides a keyed element, so a second summons on a Door that never
   *  unmounted has to replace it rather than let an expired animation stand. */
  it('remounts the inset for a fresh episode', () => {
    const render = (episode: { id: string; startedAt: number }) => act(() => root.render(
      <Door title="build-server" status="ALERT_RINGING" episode={episode} />,
    ));

    render(EPISODE);
    const first = container.querySelector('[data-alert-ring-inset="door"]');
    render(EPISODE);
    expect(container.querySelector('[data-alert-ring-inset="door"]')).toBe(first);

    render({ id: 'episode-2', startedAt: Date.now() });
    expect(container.querySelector('[data-alert-ring-inset="door"]')).not.toBe(first);
  });

  /** A Door that is not ringing has no alarm state, whatever the renderer last
   *  said about speech. */
  it('shows no alarm edge for a quiet Session', () => {
    act(() => root.render(
      <Door title="build-server" speechState="spoken" episode={null} />,
    ));

    expect(container.querySelector('[data-alert-ring-state]')).toBeNull();
    expect(container.querySelector('[data-alert-ring-inset]')).toBeNull();
  });

  it('inverts and animates the whole Door while its Session is speaking', () => {
    act(() => root.render(
      <Door title="build-server" status="ALERT_RINGING" todo speechState="speaking"
        episode={EPISODE} />,
    ));

    const door = container.querySelector<HTMLElement>('[data-alert-ring-state="speaking"]');
    expect(door?.className).toContain('bg-alarm-vs-door');
    expect(classes(door)).toContain('motion-safe:animate-alarm-pulse');
    expect(container.querySelector('[data-alert-ring-inset]')).toBeNull();
    expect(door?.textContent).toContain('SPEAKING');
    expect(door?.textContent).not.toContain('TODO');
    expect(door?.getAttribute('aria-label')).toBe('build-server, speaking');
  });

  it('marks SPOKEN with a static inset ring rather than motion', () => {
    act(() => root.render(
      <Door title="build-server" status="ALERT_RINGING" speechState="spoken"
        episode={EPISODE} />,
    ));

    const door = container.querySelector<HTMLElement>('[data-alert-ring-state="spoken"]');
    const ring = door?.querySelector<HTMLElement>('[data-alert-ring-inset="door"]');
    expect(ring).not.toBeNull();
    expect(classes(ring).some(c => c.includes('animate-'))).toBe(false);
    expect(door?.getAttribute('aria-label')).toBe('build-server, spoken');
  });

  /**
   * `spoken` is cleared only when the ring resolves, so a user who never attends
   * leaves it set indefinitely. It may not evict the speaker glyph and TODO pill
   * for that whole window — those are the baseboard's persistent status signals,
   * and a Door showing neither is indistinguishable from a quiet one.
   */
  it('keeps the speaker glyph and TODO pill visible while SPOKEN persists', () => {
    act(() => root.render(
      <Door title="build-server" status="ALERT_RINGING" todo speechState="spoken"
        episode={EPISODE} />,
    ));

    const door = container.querySelector<HTMLElement>('[data-alert-ring-state="spoken"]');
    expect(door?.querySelector('.todo-pill-shell')).not.toBeNull();
    // The speaker glyph alongside the pill, and no other icon with it.
    expect(door?.querySelectorAll('svg').length).toBe(1);
  });
});

describe('Door program status', () => {
  it('gives a blocked Door\'s TODO pill way to the blocked mark, and shows it again without a flourish', () => {
    const render = (props: { todo?: boolean; phase?: 'working' | 'blocked' | null }) =>
      act(() => root.render(<Door title="claude" episode={null} {...props} />));
    const pill = () => container.querySelector<HTMLElement>('.todo-pill-shell');

    // Working beside a TODO shows both.
    render({ todo: true, phase: 'working' });
    expect(pill()).not.toBeNull();
    render({ todo: true, phase: 'blocked' });
    expect(pill()).toBeNull();
    expect(container.querySelector('[aria-label="Blocked"]')).not.toBeNull();
    render({ todo: true, phase: null });
    expect(pill()?.dataset.flourishing).toBe('false');

    // A TODO cleared while blocked leaves nothing to flourish once unblocked.
    render({ todo: true, phase: 'blocked' });
    render({ todo: false, phase: 'blocked' });
    render({ todo: false, phase: null });
    expect(pill()).toBeNull();
  });
});

describe('Door unsaved changes', () => {
  it.each(['speaking', 'spoken'] as const)('keeps the dirty dot beside %s state', speechState => {
    act(() => root.render(<Door doorId="dirty" title="Editor" toolDirty
      speechState={speechState} todo status="ALERT_RINGING" episode={EPISODE} />));
    const door = container.querySelector('[data-door-id="dirty"]')!;
    expect(door.querySelector('[role="img"][aria-label="Unsaved changes"]')).not.toBeNull();
    expect(door.getAttribute('aria-label')).toBe(`Editor, ${speechState}, Unsaved changes`);
  });
});

describe('Door browser tabs', () => {
  it('counts a browser\'s tabs from two, beside its display glyph and in its name', () => {
    act(() => root.render(<><Door doorId="many" title="Docs" browserDisplay="agent-browser-resize" tabCount={3} episode={null} /><Door doorId="one" title="Docs" browserDisplay="agent-browser-resize" tabCount={1} episode={null} /></>));
    const many = container.querySelector('[data-door-id="many"]')!;
    expect(many.querySelector('[data-door-tab-count]')?.textContent).toBe('3');
    expect(many.getAttribute('aria-label')).toContain('3 tabs');
    expect(container.querySelector('[data-door-id="one"] [data-door-tab-count]')).toBeNull();
  });
});
