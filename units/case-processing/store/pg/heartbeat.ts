import "server-only";
import type { Pool } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import type { ProcessingPool } from "@/units/case-processing/store/pg/pool";
import type { WorkerBeat, WorkerRowsStore } from "@/units/case-processing/store/store";

/*
 * The worker heartbeat rows on `case_processing.worker_heartbeat` (NFR18.3; observability-design
 * section 3; Infrastructure Design review R-02; code-generation Step 35). Each worker upserts its
 * row every 30 s (scaled) with its release tag, its start time and, once every scheduled-job
 * registration succeeded, `registered_at`; the start-first deploy tells the new worker apart by
 * them. The live count is the rows beaten within the 90 s window, on the store's clock. A worker
 * deletes its own row at exit; rows stale for a day are deleted. Written only by `cp_job`; durations
 * are parameters. A row holds an opaque worker ID, a release tag and times: nothing else.
 */

const TABLE = "case_processing.worker_heartbeat";

/** The heartbeat rows on PostgreSQL. */
export class PgWorkerRows implements WorkerRowsStore {
  private readonly pool: Pool;

  constructor(job: ProcessingPool) {
    if (job.role !== "cp_job") throw new Error("the heartbeat uses the cp_job pool");
    this.pool = job.pool;
  }

  private async attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
    try {
      return ok(await work());
    } catch {
      return fail("STORE_UNAVAILABLE", "the heartbeat rows could not be reached");
    }
  }

  async beat(beat: WorkerBeat): Promise<Result<void>> {
    const done = await this.attempt(() =>
      this.pool.query(
        `INSERT INTO ${TABLE} (worker_id, beat_at, release, started_at, registered_at)
         VALUES ($1, clock_timestamp(), $2, to_timestamp($3 / 1000.0),
                 CASE WHEN $4::float8 IS NULL THEN NULL ELSE to_timestamp($4::float8 / 1000.0) END)
         ON CONFLICT (worker_id) DO UPDATE
            SET beat_at = clock_timestamp(),
                release = EXCLUDED.release,
                registered_at = coalesce(${TABLE}.registered_at, EXCLUDED.registered_at)`,
        [beat.workerId, beat.release, beat.startedAt, beat.registeredAt ?? null],
      ),
    );
    return done.ok ? okVoid() : done;
  }

  async liveWorkers(windowMs: number): Promise<Result<number>> {
    return this.attempt(async () => {
      const { rows } = await this.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${TABLE}
          WHERE beat_at > clock_timestamp() - make_interval(secs => $1)`,
        [windowMs / 1000],
      );
      return Number(rows[0]!.n);
    });
  }

  async removeWorker(workerId: string): Promise<Result<void>> {
    const done = await this.attempt(() =>
      this.pool.query(`DELETE FROM ${TABLE} WHERE worker_id = $1`, [workerId]),
    );
    return done.ok ? okVoid() : done;
  }

  async removeStaleWorkers(ageMs: number): Promise<Result<number>> {
    return this.attempt(async () => {
      const { rowCount } = await this.pool.query(
        `DELETE FROM ${TABLE} WHERE beat_at < clock_timestamp() - make_interval(secs => $1)`,
        [ageMs / 1000],
      );
      return rowCount ?? 0;
    });
  }
}
