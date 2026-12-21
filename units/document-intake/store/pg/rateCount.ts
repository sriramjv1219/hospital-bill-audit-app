import "server-only";
import type { SessionId } from "@/contracts/types/ids";
import type { RateCounter } from "@/units/document-intake/store/rateCount";
import type { IntakePool } from "@/units/document-intake/store/pg/pool";

/**
 * The rate count in PostgreSQL (security-design section 3): one statement per call, on the
 * database's clock, so the count holds across processes. The clean-up job expires ended windows,
 * and session deletion deletes the session's rows.
 */
export class PgRateCounter implements RateCounter {
  constructor(private readonly db: IntakePool) {}

  async count(sessionId: SessionId): Promise<number> {
    const r = await this.db.pool.query(
      `INSERT INTO document_intake.intake_rate_count (session_id, window_start, count)
       VALUES ($1, date_trunc('minute', now()), 1)
       ON CONFLICT (session_id, window_start) DO UPDATE SET count = intake_rate_count.count + 1
       RETURNING count`,
      [sessionId],
    );
    return r.rows[0].count as number;
  }
}
