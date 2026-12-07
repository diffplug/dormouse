/** The modifier keys a command-mode gesture may use, as `KeyboardEvent.code` names them. */
export const MODIFIER_CODES = [
  'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
] as const;
export type ModifierCode = typeof MODIFIER_CODES[number];

/**
 * The gesture every detector takes whole: the Wall, the iframe shim, and the
 * Standalone host's pane webviews (`docs/specs/layout.md` -> "Mode switching").
 * Pass it as one object so a field (a timeout) can join it without new plumbing.
 */
export interface LeaderGesture {
  first: ModifierCode;
  second: ModifierCode;
}

/**
 * `value` as a gesture of two different keys from `codes`, copied field by
 * field, or null: the one place a new field is validated. The iframe shim
 * embeds this function's source too, so it obeys `dualTap`'s rules below.
 */
export function normalizeLeaderGesture(value: unknown, codes: readonly string[]): LeaderGesture | null {
  const g = value as { first?: unknown; second?: unknown } | null;
  if (typeof g !== 'object' || g === null) return null;
  const first = g.first as ModifierCode, second = g.second as ModifierCode;
  if (codes.indexOf(first) < 0 || codes.indexOf(second) < 0 || first === second) return null;
  return { first: first, second: second };
}

/**
 * The gesture's first key, while it is pending: when it went down, and
 * whether AltGr's left Control has come since.
 */
export interface DualTapState {
  pending: { time: number; ctrl: boolean } | null;
}

export function newDualTapState(): DualTapState {
  return { pending: null };
}

/**
 * Feed every keydown; true when it completes `gesture`: its first key, then its
 * second, less than 500 ms apart, matched by `KeyboardEvent.code`, so AltGr is
 * `AltRight`. Any other key in between cancels it: a chord, a word, then
 * another chord is typing. The one exception is the left Control an AltGr
 * layout on Windows sends just before AltGr: once, when the second key is
 * `AltRight` and the first is not that Control.
 *
 * The iframe shim embeds this function's source (iframe-proxy-rewrite.ts), so it
 * must stay self-contained: no imports, no module-scope references, no syntax a
 * bundler lowers to a helper, no inner named functions.
 */
export function dualTap(gesture: LeaderGesture, s: DualTapState, e: { code: string }): boolean {
  const pending = s.pending;
  s.pending = null;
  const altGrControl = e.code === 'ControlLeft' && gesture.second === 'AltRight' && gesture.first !== 'ControlLeft';
  if (altGrControl && pending !== null && !pending.ctrl) {
    s.pending = { time: pending.time, ctrl: true };
    return false;
  }
  const now = Date.now();
  if (e.code === gesture.first) {
    s.pending = { time: now, ctrl: false };
    return false;
  }
  return e.code === gesture.second && pending !== null && now - pending.time < 500;
}

/**
 * How a press ends a practice try: the gesture (`good`), its second key too
 * late (`late`), a key other than the first to start (`notFirst`), a key other
 * than the second after the first (`notSecond`), or the second key right after
 * a `notSecond` (`between`).
 */
export type DualTapVerdict = 'good' | 'late' | 'notFirst' | 'notSecond' | 'between';

/** A detector's state, plus whether the last press was a `notSecond`. */
export interface DualTapPractice extends DualTapState {
  broken: boolean;
}

export function newDualTapPractice(): DualTapPractice {
  return { pending: null, broken: false };
}

/**
 * Feed every keydown, as to `dualTap`, which decides the try; this says why it
 * failed. Null while a try is still open (its first key, AltGr's left Control),
 * for an auto-repeat, which still reaches `dualTap` as in the Wall, and for a
 * left Control AltGr may have sent with no first key pending.
 */
export function judgeDualTap(gesture: LeaderGesture, s: DualTapPractice, e: { code: string; repeat: boolean }): DualTapVerdict | null {
  const wasPending = s.pending !== null;
  const good = dualTap(gesture, s, e);
  if (e.repeat) return null;
  if (!wasPending && passedOver(gesture, e)) return null;
  const broken = s.broken;
  s.broken = false;
  if (good) return 'good';
  if (s.pending !== null) return null;
  // With the first key pending, only the clock fails the second.
  if (wasPending && e.code === gesture.second) return 'late';
  if (wasPending) {
    s.broken = true;
    return 'notSecond';
  }
  return e.code === gesture.second && broken ? 'between' : 'notFirst';
}

/** Whether `dualTap` passes over `e` while a first key is pending: AltGr's left Control. */
function passedOver(gesture: LeaderGesture, e: { code: string }): boolean {
  const probe: DualTapState = { pending: { time: 0, ctrl: false } };
  dualTap(gesture, probe, e);
  return probe.pending !== null;
}
