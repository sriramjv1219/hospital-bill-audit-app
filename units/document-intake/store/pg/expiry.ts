import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { Expired, IntakeExpirer } from "@/units/document-intake/jobs/expiry";
import type { IntakePool } from "@/units/document-intake/store/pg/pool";

/**
 * The clean-up job's expiry in PostgreSQL (W16; reliability-design section 9, step 3): set-based
 * deletes on the database's clock, as the rate count, the tickets and the arrival rows are written.
 * Rate-count rows go once their window ended more than 1 minute ago, tickets after 15 s, arrival
 * rows after 1 minute. Runs on the worker's pool.
 */
export class PgExpirer implements IntakeExpirer {
  constructor(private readonly db: IntakePool) {}

  async expire(): Promise<Result<Expired>> {
    try {
      const rates = await this.db.pool.query(
        `DELETE FROM document_intake.intake_rate_count
         WHERE window_start + interval '1 minute' < now() - interval '1 minute'`,
      );
      const tickets = await this.db.pool.query(
        `DELETE FROM document_intake.renderer_ticket
         WHERE arrived_at < clock_timestamp() - interval '15 seconds'`,
      );
      const arrivals = await this.db.pool.query(
        `DELETE FROM document_intake.completion_arrival
         WHERE arrived_at < clock_timestamp() - interval '1 minute'`,
      );
      return ok({
        rateCounts: rates.rowCount ?? 0,
        tickets: tickets.rowCount ?? 0,
        arrivals: arrivals.rowCount ?? 0,
      });
    } catch {
      return fail("STORE_UNAVAILABLE", "store call failed");
    }
  }
}
