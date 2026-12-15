/**
 * The /rsi hero: the claim, the loop under it, and what says there is more.
 */
export function RsiHero() {
  return (
    <section className="relative flex h-[100svh] flex-col items-center justify-center gap-10 overflow-hidden px-6 pt-20 pb-16 text-center font-display">
      <h1 className="text-[clamp(2.75rem,8vw,6.5rem)] leading-none text-[var(--color-text)]">
        <em>Your</em> RSI is here
      </h1>
      <p className="text-[clamp(1.125rem,1.5vw+0.5rem,1.75rem)] text-[var(--color-text)]/70">
        Want. Get. Use. Want. Get. Use.
      </p>
      <ScrollCue />
    </section>
  );
}

/** What says there is more below. */
function ScrollCue() {
  return (
    <div aria-hidden="true" className="absolute bottom-8 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1 font-display text-sm uppercase tracking-[0.2em] text-[var(--color-text)]/45">
      scroll
      <Chevron />
    </div>
  );
}

/** A small down arrow: scroll on. */
export function Chevron() {
  return <svg width="14" height="8" viewBox="0 0 14 8" aria-hidden="true"><path d="M1 1l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>;
}
