/** Presses of the interrupt gesture that fire it
 *  (`docs/specs/layout.md` -> "Interrupt gesture"). */
export const INTERRUPT_PRESSES = 3;
/** The longest pause between two presses of one charge. */
export const INTERRUPT_WINDOW_MS = 1000;

/** A charge building toward the interrupt on one Surface. */
export interface InterruptCharge {
  id: string;
  /** Presses so far, 1 to `INTERRUPT_PRESSES - 1`. */
  count: number;
  /** When the last press landed. */
  at: number;
}

/** One press on `id`. A press on another Surface, or after the window lapsed,
 *  starts over; the press that completes the charge fires and leaves none. */
export function pressInterrupt(prev: InterruptCharge | null, id: string, now: number): { charge: InterruptCharge | null; fire: boolean } {
  const count = prev && prev.id === id && now - prev.at <= INTERRUPT_WINDOW_MS ? prev.count + 1 : 1;
  return count >= INTERRUPT_PRESSES ? { charge: null, fire: true } : { charge: { id, count, at: now }, fire: false };
}
