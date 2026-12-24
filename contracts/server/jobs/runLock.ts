import "server-only";
import { FIXED_DURATIONS_MS } from "@/contracts/server/config/processingConfig";

/*
 * The scheduled-job run lock (case-processing TS-4; reliability-design section 6; NFR3.11; the NFR
 * Design change note). With it, `JobRunner` runs each registered job once per interval and on one
 * worker at a time, however many workers run. case-processing implements it on its
 * `scheduled_job_run` table; this in-memory form is for unit tests and the in-app profiles, where
 * one process runs every job.
 */

/** One run per interval, one holder at a time (reliability-design section 6). */
export interface ScheduledRunLock {
  /** Takes the lock when it is free and the job is due; answers a token, or null. */
  take(name: string, intervalMs: number, holder: string): Promise<number | null>;
  /** Renews a held lock; false when it was lost. */
  renew(name: string, token: number): Promise<boolean>;
  /** Ends the run: clears the lock and sets lastFinishedAt. */
  finish(name: string, token: number): Promise<void>;
  /** The last start, for the missed-run check (R-18). */
  lastStartedAt(name: string): Promise<Date | null>;
}

/** The clock the in-memory lock reads: milliseconds since the epoch. */
export interface RunLockClock {
  now(): number;
}

/** What the in-memory lock is built with: its lease and due tolerance, already scaled. */
export interface InMemoryRunLockOptions {
  readonly clock?: RunLockClock;
  /** The lock's lease: 45 s unscaled. */
  readonly leaseMs?: number;
  /** A job is due this long before its interval has fully passed: 5 s unscaled (review R-07). */
  readonly dueToleranceMs?: number;
}

interface LockRow {
  holder?: string;
  token: number;
  expiresAt?: number;
  lastStartedAt?: number;
  lastFinishedAt?: number;
}

/**
 * The run lock in memory, with the same rules as the SQL of reliability-design section 6: the lock
 * is taken only when it is free or its lease ran out, and the job is due (its interval has passed,
 * less the tolerance), or its last run started and never finished (a lost run is taken at once,
 * review R-06). Every take raises the token, so a holder that lost the lock cannot renew or finish.
 */
export class InMemoryRunLock implements ScheduledRunLock {
  private readonly rows = new Map<string, LockRow>();
  private readonly clock: RunLockClock;
  private readonly leaseMs: number;
  private readonly dueToleranceMs: number;

  constructor(options: InMemoryRunLockOptions = {}) {
    this.clock = options.clock ?? { now: () => Date.now() };
    this.leaseMs = options.leaseMs ?? FIXED_DURATIONS_MS.runLockLease;
    this.dueToleranceMs = options.dueToleranceMs ?? FIXED_DURATIONS_MS.dueTolerance;
  }

  async take(name: string, intervalMs: number, holder: string): Promise<number | null> {
    const now = this.clock.now();
    const row = this.rows.get(name) ?? { token: 0 };
    this.rows.set(name, row);
    const free = row.expiresAt === undefined || row.expiresAt < now;
    const due =
      row.lastStartedAt === undefined ||
      row.lastStartedAt <= now - intervalMs + this.dueToleranceMs ||
      row.lastFinishedAt === undefined ||
      row.lastFinishedAt < row.lastStartedAt;
    if (!free || !due) return null;
    row.holder = holder;
    row.token += 1;
    row.expiresAt = now + this.leaseMs;
    row.lastStartedAt = now;
    return row.token;
  }

  async renew(name: string, token: number): Promise<boolean> {
    const row = this.rows.get(name);
    if (!row || row.token !== token || row.holder === undefined) return false;
    row.expiresAt = this.clock.now() + this.leaseMs;
    return true;
  }

  async finish(name: string, token: number): Promise<void> {
    const row = this.rows.get(name);
    if (!row || row.token !== token) return;
    row.holder = undefined;
    row.expiresAt = undefined;
    row.lastFinishedAt = this.clock.now();
  }

  async lastStartedAt(name: string): Promise<Date | null> {
    const started = this.rows.get(name)?.lastStartedAt;
    return started === undefined ? null : new Date(started);
  }

  /** Who holds a job's lock now, if anyone (tests). */
  holderOf(name: string): string | undefined {
    const row = this.rows.get(name);
    if (!row || row.expiresAt === undefined || row.expiresAt < this.clock.now()) return undefined;
    return row.holder;
  }
}
