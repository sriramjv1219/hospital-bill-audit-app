/*
 * The tab's own count of a long run of calls (internal-ui performance-design section 5; NFR1.7;
 * code-generation Steps 32 and 33). The API allows 120 calls a minute per staff session (CN-15);
 * a page upload or a synthetic-set registration waits before a call that would make more than
 * 110 within a rolling minute, keeping a margin for the draft timer and other tabs. Another tab
 * can still cause a 429, which the caller handles. The clock and the wait are passed in, so tests
 * run on a fake clock.
 */

/** The most calls a paced run sends within any rolling minute. */
export const PACED_CALLS_PER_MINUTE = 110;
/** The rolling window. */
export const PACE_WINDOW_MS = 60_000;

export class CallPacer {
  private sent: number[] = [];

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly limit: number = PACED_CALLS_PER_MINUTE,
    private readonly windowMs: number = PACE_WINDOW_MS,
  ) {}

  /** The calls counted in the current window. */
  inWindow(): number {
    const at = this.now();
    this.sent = this.sent.filter((s) => at - s < this.windowMs);
    return this.sent.length;
  }

  /** Waits until one more call fits in the window, then counts it. */
  async ready(): Promise<void> {
    for (;;) {
      if (this.inWindow() < this.limit) {
        this.sent.push(this.now());
        return;
      }
      await this.sleep(Math.max(1, this.sent[0]! + this.windowMs - this.now()));
    }
  }
}
