// The per-session rate count (LC-2; security-design section 3; NFR7.4; code-generation Step 21):
// a fixed one-minute window, 300 calls a minute per session; the 301st call of a window answers
// 429 RATE_LIMITED. The count lives in the record store so it holds across processes; this file
// holds the port, the rule and the in-memory count of the dev and E2E profile.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { IntakeClock } from "@/units/document-intake/boundary";

/** Calls a session may make in one window (NFR7.4). */
export const RATE_LIMIT_PER_MINUTE = 300;
/** The window: one minute, starting on the minute. */
export const RATE_WINDOW_MS = 60_000;

/** Where calls are counted. */
export interface RateCounter {
  /** Counts one call of the session in the current window and answers the window's count. */
  count(sessionId: SessionId): Promise<number>;
}

/** Counts the call and answers RATE_LIMITED past 300 in the window. */
export async function checkRate(counter: RateCounter, sessionId: SessionId): Promise<Result<void>> {
  let count: number;
  try {
    count = await counter.count(sessionId);
  } catch {
    return fail("STORE_UNAVAILABLE", "rate count not reachable");
  }
  if (count > RATE_LIMIT_PER_MINUTE) {
    return fail("RATE_LIMITED", "too many calls in a minute", RATE_LIMIT_PER_MINUTE);
  }
  return ok(undefined);
}

/** The in-memory count: one row per session and window; ended windows are pruned as it goes. */
export class InMemoryRateCounter implements RateCounter {
  private readonly rows = new Map<string, { windowStart: number; count: number }>();

  constructor(private readonly clock: IntakeClock) {}

  async count(sessionId: SessionId): Promise<number> {
    const windowStart = Math.floor(this.clock.now() / RATE_WINDOW_MS) * RATE_WINDOW_MS;
    for (const [key, row] of this.rows) {
      if (row.windowStart < windowStart) this.rows.delete(key);
    }
    const row = this.rows.get(sessionId);
    if (!row || row.windowStart !== windowStart) {
      this.rows.set(sessionId, { windowStart, count: 1 });
      return 1;
    }
    row.count += 1;
    return row.count;
  }

  /** Drops a session's rows (session deletion). */
  forget(sessionId: SessionId): void {
    this.rows.delete(sessionId);
  }

  /** Deletes the rows whose window ended before `before` (the clean-up job); answers how many. */
  expire(before: number): number {
    let n = 0;
    for (const [key, row] of this.rows) {
      if (row.windowStart + RATE_WINDOW_MS < before) {
        this.rows.delete(key);
        n += 1;
      }
    }
    return n;
  }

  /** Rows held (tests). */
  get size(): number {
    return this.rows.size;
  }
}
