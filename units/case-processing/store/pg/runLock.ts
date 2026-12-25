import "server-only";
import type { Pool } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { ScheduledRunLock } from "@/contracts/server/jobs/runLock";
import type { ProcessingPool } from "@/units/case-processing/store/pg/pool";

/*
 * The scheduled-job run lock on `case_processing.scheduled_job_run` (TS-4; NFR3.11;
 * reliability-design section 6; reviews R-06, R-07, R-18; code-generation Step 35). The contracts'
 * `JobRunner` uses it through `ScheduledRunLock`, so each registered job runs once per interval and
 * on one worker at a time, however many workers run. Written only by `cp_job` in the worker.
 *
 * - take: one statement, on the store's clock, that takes the lock only when it is free or its lease
 *   ran out, and the job is due (its interval passed, less the 5 s tolerance), or its last run started
 *   and never finished (a lost run is taken at once). It raises the token, so a holder that lost the
 *   lock can neither renew nor finish.
 * - renew: `WHERE name AND lock_token AND holder IS NOT NULL`; false when the lock was lost.
 * - finish: clears the holder and the lease and sets `last_finished_at`.
 * - lastStartedAt: the stored last start, for the missed-run check across restarts (R-18).
 * Every duration is a parameter (`make_interval(secs => $n)`), already scaled (TS-5). A store
 * failure rejects, and `JobRunner` treats it as STORE_UNAVAILABLE for that tick.
 */

const TABLE = "case_processing.scheduled_job_run";
/** A registered job's name, as the table's CHECK allows it. */
const NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** What the run lock is built with: the `cp_job` pool and its lease and tolerance, scaled. */
export interface PgRunLockOptions {
  readonly job: ProcessingPool;
  readonly leaseMs: number;
  readonly dueToleranceMs: number;
}

/** The run lock on PostgreSQL. */
export class PgRunLock implements ScheduledRunLock {
  private readonly pool: Pool;

  constructor(private readonly options: PgRunLockOptions) {
    if (options.job.role !== "cp_job") throw new Error("the run lock uses the cp_job pool");
    this.pool = options.job.pool;
  }

  /** Registration: inserts each job's row if it is missing (reliability-design section 6). */
  async ensureRows(names: readonly string[]): Promise<Result<void>> {
    if (names.some((name) => !NAME_PATTERN.test(name))) {
      return fail("VALIDATION_FAILED", "a scheduled job name is not in the expected form");
    }
    try {
      await this.pool.query(
        `INSERT INTO ${TABLE} (name) SELECT unnest($1::text[]) ON CONFLICT (name) DO NOTHING`,
        [[...names]],
      );
      return ok(undefined);
    } catch {
      return fail("STORE_UNAVAILABLE", "the run-lock rows could not be written");
    }
  }

  async take(name: string, intervalMs: number, holder: string): Promise<number | null> {
    const { rows } = await this.pool.query<{ lock_token: number }>(
      `UPDATE ${TABLE}
          SET holder = $2,
              lock_token = lock_token + 1,
              lock_expires_at = clock_timestamp() + make_interval(secs => $4),
              last_started_at = clock_timestamp()
        WHERE name = $1
          AND (lock_expires_at IS NULL OR lock_expires_at < clock_timestamp())
          AND (last_started_at IS NULL
               OR last_started_at <= clock_timestamp() - make_interval(secs => $3)
                                     + make_interval(secs => $5)
               OR last_finished_at IS NULL
               OR last_finished_at < last_started_at)
      RETURNING lock_token`,
      [
        name,
        holder,
        intervalMs / 1000,
        this.options.leaseMs / 1000,
        this.options.dueToleranceMs / 1000,
      ],
    );
    return rows[0] ? Number(rows[0].lock_token) : null;
  }

  async renew(name: string, token: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE ${TABLE} SET lock_expires_at = clock_timestamp() + make_interval(secs => $3)
        WHERE name = $1 AND lock_token = $2 AND holder IS NOT NULL`,
      [name, token, this.options.leaseMs / 1000],
    );
    return (rowCount ?? 0) > 0;
  }

  async finish(name: string, token: number): Promise<void> {
    await this.pool.query(
      `UPDATE ${TABLE} SET holder = NULL, lock_expires_at = NULL,
                           last_finished_at = clock_timestamp()
        WHERE name = $1 AND lock_token = $2`,
      [name, token],
    );
  }

  async lastStartedAt(name: string): Promise<Date | null> {
    const { rows } = await this.pool.query<{ last_started_at: number | null }>(
      `SELECT last_started_at FROM ${TABLE} WHERE name = $1`,
      [name],
    );
    const started = rows[0]?.last_started_at;
    return started === null || started === undefined ? null : new Date(Number(started));
  }
}
