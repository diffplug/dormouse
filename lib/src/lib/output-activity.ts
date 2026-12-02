/** ms — painting output must keep coming this long to count as busy, longer than a repaint or a resize burst lasts. */
const BUSY_AFTER_MS = 1_000;
/** ms — the longest pause a run of output may hold before it is busy: above the longest in-turn gap recorded (575 ms, agents recorded 2026-11), below an idle repaint's (a blinking cursor, a clock). */
const RUN_GAP_MS = 750;
/** ms — silence that ends a run of output, and with it busy. */
const QUIET_MS = 2_000;

/**
 * Whether one Session's program looks busy from its output alone: painting
 * output has kept coming for a while. Its owner keeps the echo of the user's
 * own typing out. It suits a spinner, trading a second of lag for no flicker:
 * never busy on one chunk, so a repaint, a resize burst, or one keystroke's
 * echo never spins it. Known limit: once busy, a slow steady repaint (a clock,
 * a blinking cursor) holds it. It knows nothing about what the program is or
 * what its quiet means.
 */
export class OutputActivity {
  private isBusy = false;
  private disposed = false;
  private runStart: number | null = null;
  private lastOutputAt = -Infinity;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly onChange: (busy: boolean) => void;

  constructor({ onChange }: { onChange: (busy: boolean) => void }) {
    this.onChange = onChange;
  }

  get busy(): boolean {
    return this.isBusy;
  }

  /** A chunk that paints (`outputPaints`) reached the renderer. */
  output(): void {
    if (this.disposed) return;
    const now = Date.now();
    // The quiet timer can run late: a quiet period already elapsed is quiet, and
    // this chunk starts a new run.
    if (now - this.lastOutputAt >= QUIET_MS) this.setBusy(false);
    // While busy, a pause restarting the run is harmless: only quiet ends busy.
    if (this.runStart === null || now - this.lastOutputAt > RUN_GAP_MS) this.runStart = now;
    this.lastOutputAt = now;
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.runStart = null;
      this.setBusy(false);
    }, QUIET_MS);
    if (now - this.runStart >= BUSY_AFTER_MS) this.setBusy(true);
  }

  /** Quiet, forgetting the output so far. Silent, like any change its owner
   *  makes and publishes itself. */
  reset(): void {
    clearTimeout(this.quietTimer);
    this.runStart = null;
    this.lastOutputAt = -Infinity;
    this.isBusy = false;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.quietTimer);
  }

  private setBusy(busy: boolean): void {
    if (this.isBusy === busy || this.disposed) return;
    this.isBusy = busy;
    this.onChange(busy);
  }
}
