import "server-only";
import {
  ARRIVAL_KEEP_MS,
  BURST_WINDOW_MS,
  type ArrivalLog,
} from "@/units/document-intake/telemetry/burst";
import type { IntakePool } from "@/units/document-intake/store/pg/pool";

/**
 * The arrival log in PostgreSQL (R-12, R-09): one row per completion, a time only, counted with
 * the database's clock across every process. Its own row is excluded from its count.
 */
export class PgArrivalLog implements ArrivalLog {
  constructor(private readonly db: IntakePool) {}

  async arrive(): Promise<number> {
    const r = await this.db.pool.query(
      `WITH mine AS (
         INSERT INTO document_intake.completion_arrival DEFAULT VALUES RETURNING arrival_id, arrived_at
       ), pruned AS (
         DELETE FROM document_intake.completion_arrival
         WHERE arrived_at < clock_timestamp() - make_interval(secs => $2::double precision / 1000)
       )
       SELECT count(*)::int AS n FROM document_intake.completion_arrival a, mine
       WHERE a.arrival_id <> mine.arrival_id
         AND a.arrived_at >= mine.arrived_at - make_interval(secs => $1::double precision / 1000)
         AND a.arrived_at <= mine.arrived_at`,
      [BURST_WINDOW_MS, ARRIVAL_KEEP_MS],
    );
    return r.rows[0].n as number;
  }
}
