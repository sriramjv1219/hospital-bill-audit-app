// The call counts behind the good-call ratio (NFR3.1, NFR18.1; monitoring-design "Good-call ratio";
// Infrastructure Design review-02 R-16, settled by code-generation Q4 A; code-generation Step 45).
// Each process counts the C9 and C6 operation calls this unit answered (from routes and from other
// units) and those answered `INTERNAL` or `STORE_UNAVAILABLE`. The counts are sent as two gauges,
// `case-processing.calls` and `case-processing.bad-calls`, each with `count` only, and reset:
//   - every 60 s (scaled) on an unref'd timer;
//   - at the end of a request, through Next.js `after()`, when 60 s have passed since the last flush
//     (the processing routes ask for it, so a short-lived app instance still reports while families
//     poll their progress);
//   - on `SIGTERM` (the app process registers the handler at start-up; the worker flushes in its
//     drain).
// A minute with no call sends nothing: the ratio is summed over the calls that were made. A
// short-lived instance can lose its last partial minute; the fast-burn alert's 200-call floor
// allows for that (hosting checklist note). No gauge carries an ID.
import "@/units/case-processing/boundary";
import { systemClock, type Millis, type ProcessingClock } from "@/units/case-processing/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import { log } from "@/contracts/server/log/logger";

/** The codes that make a call a bad call (monitoring-design, "Good-call ratio"). */
export const BAD_CALL_CODES: readonly ErrorCode[] = ["INTERNAL", "STORE_UNAVAILABLE"];

/** What the counts are built with. */
export interface CallCountsDeps {
  /** The flush interval, already scaled (the gauge interval, 60 s). */
  readonly intervalMs: number;
  readonly clock?: ProcessingClock;
}

/** The process signals the counts listen to (the Node process, or a test double). */
export interface SignalSource {
  once(signal: "SIGTERM", listener: () => void): unknown;
  removeListener(signal: "SIGTERM", listener: () => void): unknown;
}

/** One process's call counts. */
export class CallCounts {
  private calls = 0;
  private bad = 0;
  private lastFlushAt: Millis;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly clock: ProcessingClock;

  constructor(private readonly deps: CallCountsDeps) {
    if (!Number.isFinite(deps.intervalMs) || deps.intervalMs <= 0)
      throw new Error("the call-count interval must be a positive number of milliseconds");
    this.clock = deps.clock ?? systemClock;
    this.lastFlushAt = this.clock.now();
  }

  /** The counts not yet sent (tests and the drain). */
  get pending(): { readonly calls: number; readonly bad: number } {
    return { calls: this.calls, bad: this.bad };
  }

  /** Counts one answered call. */
  record(result: Result<unknown>): void {
    this.calls += 1;
    if (!result.ok && BAD_CALL_CODES.includes(result.error.code)) this.bad += 1;
  }

  /** Wraps an operation so each call is counted; a thrown error counts as a bad call. */
  counted<A extends unknown[], T>(
    operation: (...args: A) => Promise<Result<T>>,
  ): (...args: A) => Promise<Result<T>> {
    return async (...args: A) => {
      let result: Result<T>;
      try {
        result = await operation(...args);
      } catch (error) {
        this.calls += 1;
        this.bad += 1;
        throw error;
      }
      this.record(result);
      return result;
    };
  }

  /** Sends both gauges if any call was counted, and starts a new interval. */
  flush(): void {
    this.lastFlushAt = this.clock.now();
    if (this.calls === 0) return;
    const calls = this.calls;
    const bad = this.bad;
    this.calls = 0;
    this.bad = 0;
    log("case-processing.calls", { count: calls });
    log("case-processing.bad-calls", { count: bad });
  }

  /** Flushes when a whole interval has passed since the last flush (the end-of-request path). */
  flushIfDue(): boolean {
    if (this.clock.now() - this.lastFlushAt < this.deps.intervalMs) return false;
    this.flush();
    return true;
  }

  /** Flushes every interval on an unref'd timer. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.flush(), this.deps.intervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Stops the timer (the counts stay until the next flush). */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Flushes once on the first `SIGTERM`; answers the function that removes the listener. */
  flushOnSigterm(source: SignalSource): () => void {
    const listener = () => this.flush();
    source.once("SIGTERM", listener);
    return () => void source.removeListener("SIGTERM", listener);
  }
}
