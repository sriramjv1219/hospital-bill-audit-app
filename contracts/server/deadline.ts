import "server-only";
import type { Failure, Result } from "@/contracts/types/errors";
import type { ErrorCode } from "@/contracts/types/errors";
import { fail, internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import type { RetryPolicy } from "@/contracts/server/retry/policies";

/*
 * The request and run deadline (session-privacy reliability-design section 2; security-design
 * section 5; NFR Design change notes; code-generation Step 4). A deadline holds an end time and an
 * injected clock. Every store call made under it gets the smaller of its policy's limit and the time
 * left, and a retry is made only when its wait and its next full attempt still fit, so the retries
 * of `STORE_POLICY` can never run past a route's answer. Routes without a deadline keep today's
 * behaviour.
 */

/** The clock a deadline reads; injected so tests control time. */
export interface DeadlineClock {
  now(): number;
}

const SYSTEM_CLOCK: DeadlineClock = Object.freeze({ now: () => Date.now() });

/** A wait; injected so tests control time. Defaults to a real timer. */
export type DeadlineSleep = (ms: number) => Promise<void>;

const realSleep: DeadlineSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The largest whole number of milliseconds a deadline takes: about 24 days, a timer's own limit. */
const MAX_DEADLINE_MS = 2_147_483_647;

/** A point in time by which work must be done, with the clock that measures it. */
export class Deadline {
  private constructor(
    /** When the deadline was made, in the clock's milliseconds. */
    readonly startedAt: number,
    /** When it ends, in the clock's milliseconds. */
    readonly endsAt: number,
    private readonly clock: DeadlineClock,
    private readonly sleep: DeadlineSleep,
  ) {}

  /** A deadline `ms` from now. `ms` must be a whole number of milliseconds from 0 to about 24 days. */
  static after(
    ms: number,
    options: { readonly clock?: DeadlineClock; readonly sleep?: DeadlineSleep } = {},
  ): Deadline {
    if (!Number.isInteger(ms) || ms < 0 || ms > MAX_DEADLINE_MS) {
      throw new RangeError("a deadline is a whole number of milliseconds from 0 to 2147483647");
    }
    const clock = options.clock ?? SYSTEM_CLOCK;
    const now = clock.now();
    return new Deadline(now, now + ms, clock, options.sleep ?? realSleep);
  }

  /** The milliseconds left, never below 0. */
  msLeft(): number {
    return Math.max(0, this.endsAt - this.clock.now());
  }

  /** True once the end time has been reached. */
  expired(): boolean {
    return this.msLeft() === 0;
  }

  /**
   * The deadline `ms` after this one started, never later than this one: for example the 9.5 s
   * answer time of a 10 s end-route deadline (`deadline.at(9_500)`).
   */
  at(ms: number): Deadline {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("at() takes a duration from 0");
    return new Deadline(
      this.startedAt,
      Math.min(this.endsAt, this.startedAt + ms),
      this.clock,
      this.sleep,
    );
  }

  /**
   * The deadline `ms` from now, never later than this one: the cap of one attempt, the smaller of
   * its policy's limit and the time left (session-privacy NFR3.2; code-generation review-01 R-03).
   */
  cappedTo(ms: number): Deadline {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("cappedTo() takes a duration from 0");
    const now = this.clock.now();
    return new Deadline(now, Math.min(this.endsAt, now + ms), this.clock, this.sleep);
  }

  /**
   * `policy` capped by this deadline: each attempt gets the smaller of its limit and the time left,
   * and all attempts end by the deadline. Used with `run`, which also makes no retry that would not
   * fit; a caller that uses the contracts `withRetry` gets the per-attempt cap and the total limit.
   */
  capped(policy: RetryPolicy): RetryPolicy {
    const left = this.msLeft();
    return Object.freeze({
      ...policy,
      attemptTimeoutMs: Math.min(policy.attemptTimeoutMs, left),
      totalLimitMs: Math.min(policy.totalLimitMs ?? Number.POSITIVE_INFINITY, left),
    });
  }

  /**
   * Calls `attempt` under `policy` within this deadline. Each attempt gets the smaller of the
   * policy's limit and the time left; a failure whose code the policy retries is tried again only
   * when the wait before it plus the policy's full attempt limit fit in the time left, so no retry
   * is started that the deadline would cut short. When nothing more fits, the last failure is
   * answered at once (with the policy's final code). A deadline already passed makes no attempt.
   */
  async run<T>(policy: RetryPolicy, attempt: () => Promise<Result<T>>): Promise<Result<T>> {
    let last: Failure | undefined;
    for (let index = 0; index <= policy.retries; index += 1) {
      if (index > 0) {
        const wait = policy.backoffMs[index - 1] ?? 0;
        if (wait + policy.attemptTimeoutMs > this.msLeft()) break;
        await this.sleep(wait);
      }
      const limit = Math.min(policy.attemptTimeoutMs, this.msLeft());
      if (limit <= 0) break;
      const result = await this.within(attempt, limit, policy.timeoutCode, policy.name);
      if (result.ok) return result;
      last = result;
      log("retry.attempt-failed", { step: policy.name, code: result.error.code, count: index + 1 });
      if (!policy.retryOn.includes(result.error.code)) return result;
    }
    const final = last ?? fail(policy.timeoutCode, "the deadline left no time for an attempt");
    return policy.finalCode ? fail(policy.finalCode, final.error.reason) : final;
  }

  /**
   * Answers `work`'s result, or a failure with `code` when the deadline is reached first. The work
   * is not stopped: a caller that gives up still lets it finish, and a store call made under the
   * deadline is cancelled on the server by its own statement limit.
   */
  race<T>(work: Promise<Result<T>>, code: ErrorCode = "STORE_UNAVAILABLE"): Promise<Result<T>> {
    return this.within(() => work, this.msLeft(), code, "store-call");
  }

  private async within<T>(
    attempt: () => Promise<Result<T>>,
    limitMs: number,
    code: ErrorCode,
    step: RetryPolicy["name"],
  ): Promise<Result<T>> {
    if (limitMs <= 0) return fail(code, "the deadline has passed");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<Failure>((resolve) => {
      timer = setTimeout(() => resolve(fail(code, "the deadline was reached")), limitMs);
    });
    const run = (async (): Promise<Result<T>> => {
      try {
        return await attempt();
      } catch (error) {
        logFault("unit.fault", error, { step });
        return internal();
      }
    })();
    try {
      return await Promise.race([run, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }
}
