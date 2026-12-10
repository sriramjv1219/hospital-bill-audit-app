import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail, internal } from "@/contracts/server/errors/result";
import { logFault } from "@/contracts/server/log/logger";

/*
 * The build deadline (security-design section 10; NFR1.1, NFR3.1). A build has 50 s from the start
 * of `buildFindings`. Every store call and the grievance-timelines call get the smaller of 5 s and
 * the time left; a call that fails with STORE_UNAVAILABLE is tried again after 100, 200 and 400 ms,
 * but only when that wait and one more full attempt still fit before the deadline. Time comes from
 * an injected clock, so tests run the 50 s on a fake one.
 */

/** Where time comes from: real in production, fake in tests. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Resolves after `ms` milliseconds of this clock; never, once `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** The real clock. */
export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }),
};

/** How long a build may take, from the start of `buildFindings` (section 10). */
export const BUILD_DEADLINE_MS = 50_000;
/** The longest one store call may take. */
export const CALL_LIMIT_MS = 5_000;
/** The waits before each retry of a store call (the contracts store policy). */
export const RETRY_BACKOFF_MS: readonly number[] = [100, 200, 400];

/** A deadline, with calls that respect it. */
export class Deadline {
  constructor(
    readonly clock: Clock,
    /** The deadline, in clock milliseconds. */
    readonly at: number,
  ) {}

  /** Milliseconds left; 0 or less once the deadline has passed. */
  left(): number {
    return this.at - this.clock.now();
  }

  passed(): boolean {
    return this.left() <= 0;
  }

  /** One attempt within min(5 s, time left); a thrown fault becomes INTERNAL. */
  private async attempt<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
    const limit = Math.min(CALL_LIMIT_MS, this.left());
    if (limit <= 0) return fail("STORE_UNAVAILABLE", "the build deadline has passed");
    const timer = new AbortController();
    const timedOut = this.clock
      .sleep(limit, timer.signal)
      .then((): Result<T> => fail("STORE_UNAVAILABLE", "the call ran out of time"));
    const run = (async (): Promise<Result<T>> => {
      try {
        return await call();
      } catch (error) {
        logFault("unit.fault", error, { step: "store-call" });
        return internal();
      }
    })();
    try {
      return await Promise.race([run, timedOut]);
    } finally {
      // The timer of a settled call never fires, so no stray timer is left behind.
      timer.abort();
    }
  }

  /** A store call with the deadline's time limit and retries (section 10). */
  async call<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
    let result = await this.attempt(call);
    for (const backoff of RETRY_BACKOFF_MS) {
      if (result.ok || result.error.code !== "STORE_UNAVAILABLE") return result;
      // Retry only when the wait and one more full attempt still fit.
      if (this.left() < backoff + CALL_LIMIT_MS) return result;
      await this.clock.sleep(backoff);
      result = await this.attempt(call);
    }
    return result;
  }
}
