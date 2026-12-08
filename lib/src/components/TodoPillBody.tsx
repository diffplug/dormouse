import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { clsx } from 'clsx';
import { getTodoSpotlight, subscribeToTodoSpotlight } from '../lib/todo-spotlight';
import { animationClockStyle } from './alert-ring';

/** The flourish's length in wall.css. */
const FLOURISH_MS = 400;

/** The TODO pill's body, for a pill shell (`todo-pill-shell`): always the
 *  fixed word `TODO`, never notification text, which belongs in the preview and
 *  detail surfaces. A grid-stacked <letters, check>, so the pill width stays
 *  stable across steady/flourishing states — the CSS drives the animation. */
export const TODO_PILL_BODY: ReactNode = (
  <span className="todo-pill-stack">
    <span className="todo-pill-stack__letters">TODO</span>
    <span className="todo-pill-stack__check" aria-hidden>✓</span>
  </span>
);

/**
 * Shared render body + flourish state for the TODO pill.
 *
 * Returns `visible: false` when the pill should not render at all.
 * Returns `flourishing: true` briefly after a TODO clears so the
 * caller can set `data-flourishing="true"` on its pill shell.
 * `blocked`: the blocked mark has the pill's place, so it shows nothing; a
 * TODO cleared meanwhile, or a flourish under way, never flourishes later.
 */
export function useTodoPillContent(todo: boolean, blocked = false): {
  visible: boolean;
  flourishing: boolean;
  body: ReactNode;
} {
  const [flourishing, setFlourishing] = useState(false);
  const prevRef = useRef<boolean>(todo);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = todo;
    if (blocked || (prev && !todo)) {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = blocked ? null : setTimeout(() => {
        setFlourishing(false);
        timerRef.current = null;
      }, FLOURISH_MS);
      setFlourishing(!blocked);
    }
  }, [todo, blocked]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const visible = !blocked && (todo || flourishing);

  return { visible, flourishing, body: visible ? TODO_PILL_BODY : null };
}

/**
 * The landing spotlight's overlay, for a `relative` pill shell: rendered only
 * while the latest `spotlightTodo` signal names `surfaceId`, remounted per
 * signal so a repeat replays it. The pulse runs on the signal's clock, so a pill
 * that mounts long after lands past its end instead of replaying it; `className`
 * carries the pill's own extent and corners. The CSS (`.todo-spotlight` in
 * `wall.css`) animates it.
 */
export function TodoSpotlight({ surfaceId, className }: { surfaceId: string; className?: string }) {
  const spotlight = useSyncExternalStore(subscribeToTodoSpotlight, getTodoSpotlight);
  const mine = spotlight?.surfaceId === surfaceId ? spotlight : null;
  // Anchored once per signal: recomputing the clock on a later render would
  // shove a live pulse back to its start.
  const style = useMemo(() => (mine ? animationClockStyle(mine.startedAt) : undefined), [mine]);
  if (!mine) return null;
  return (
    <span
      key={mine.seq}
      data-todo-spotlight={mine.seq}
      aria-hidden
      style={style}
      className={clsx('todo-spotlight pointer-events-none absolute bg-current/30', className)}
    />
  );
}
