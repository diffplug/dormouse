const WORDS = ["Want.", "Get.", "Use."] as const;
/** One turn of the loop, in columns of the monospace face it is set in. */
const TURN = WORDS.join(" ").length + 1;
/** Turns in a row: more than the widest screen shows at any offset. */
const TURNS = 16;
/** Seconds the light rests on each word of the middle row. */
const STEP = 1.2;

/** Each row drifts one turn and starts over, seamlessly; the light walks
 *  want, get, use along the middle row. */
const TEXTURE_CSS = `
@keyframes rsi-drift { from { translate: ${-4 * TURN}ch 0 } to { translate: ${-5 * TURN}ch 0 } }
@keyframes rsi-lit { 0%, 28% { color: var(--color-caramel) } 40%, 100% { color: inherit } }
.rsi-row { animation: rsi-drift 24s linear infinite; translate: ${-4 * TURN}ch 0 }
.rsi-row:nth-child(even) { animation-direction: reverse }
.rsi-lit { animation: rsi-lit ${STEP * WORDS.length}s linear infinite }
@media (prefers-reduced-motion: reduce) { .rsi-row, .rsi-lit { animation: none } }
`;

/**
 * The /rsi hero: the claim, the loop it runs on as a texture, and what it is,
 * right above the demo.
 */
export function RsiHero() {
  return (
    <section className="flex flex-col items-center gap-8 overflow-x-clip px-6 pt-32 pb-8 text-center md:pt-36">
      <style>{TEXTURE_CSS}</style>
      <h1 className="font-display text-[clamp(2.5rem,6vw,5rem)] leading-none text-[var(--color-text)]">
        <em>Your</em> RSI is here.
      </h1>
      <p className="sr-only">Want. Get. Use.</p>
      <div
        aria-hidden="true"
        className="w-screen overflow-hidden font-display text-[clamp(1.25rem,1.5vw+0.5rem,1.75rem)] leading-snug [mask-image:linear-gradient(to_right,transparent,black_20%,black_80%,transparent)]"
      >
        {[0, 1, 2].map((index) => (
          <div key={index} className={`rsi-row whitespace-pre ${index === 1 ? "text-[var(--color-text)]/60" : "text-[var(--color-text)]/20"}`}>
            {Array.from({ length: TURNS }, () => WORDS).flat().map((word, at) => (
              <span
                key={at}
                className={index === 1 ? "rsi-lit" : undefined}
                style={index === 1 ? { animationDelay: `${(at % WORDS.length) * STEP}s` } : undefined}
              >
                {word}{" "}
              </span>
            ))}
          </div>
        ))}
      </div>
      <p className="max-w-2xl text-balance text-xl leading-relaxed text-[var(--color-text)]/80">
        A mux for terminals and browsers where creating and improving tools is as easy as using them.
      </p>
    </section>
  );
}

/** A small down arrow: scroll on. */
export function Chevron() {
  return <svg width="14" height="8" viewBox="0 0 14 8" aria-hidden="true"><path d="M1 1l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>;
}
