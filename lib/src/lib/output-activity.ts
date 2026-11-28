/** ms — output this soon after user input is its echo, not the program working. */
const ECHO_MS = 250;
/** ms — painting output must keep coming this long to count as busy, longer than a repaint or a resize burst lasts. */
const BUSY_AFTER_MS = 1_000;
/** ms — silence that ends a run of output, and with it busy. */
const QUIET_MS = 2_000;

export interface OutputActivityOptions {
  onChange?: (busy: boolean) => void;
}

/**
 * Whether one Session's program looks busy from its output alone: painting
 * output has kept coming for a while, and not as the echo of the user's own
 * typing. It suits a spinner, trading a second of lag for no flicker; it knows
 * nothing about what the program is or what its quiet means.
 */
export class OutputActivity {
  private isBusy = false;
  private disposed = false;
  private runStart: number | null = null;
  private lastOutputAt = -Infinity;
  private lastInputAt = -Infinity;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly onChange: ((busy: boolean) => void) | null;

  constructor(options?: OutputActivityOptions) {
    this.onChange = options?.onChange ?? null;
  }

  get busy(): boolean {
    return this.isBusy;
  }

  /** A chunk that paints (`outputPaints`) reached the renderer. */
  output(now = Date.now()): void {
    if (this.disposed || now - this.lastInputAt < ECHO_MS) return;
    // Checked against the clock too: the quiet timer can run late.
    if (this.runStart === null || now - this.lastOutputAt > QUIET_MS) this.runStart = now;
    this.lastOutputAt = now;
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => {
      this.runStart = null;
      this.setBusy(false);
    }, Math.max(0, now + QUIET_MS - Date.now()));
    if (now - this.runStart >= BUSY_AFTER_MS) this.setBusy(true);
  }

  /** The user's input reached the program. Kept across `reset`: the keystroke
   *  that starts a command precedes its boundary, and so does its echo. */
  input(now = Date.now()): void {
    this.lastInputAt = now;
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
    this.onChange?.(busy);
  }
}
