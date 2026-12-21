// What the clean-up job expires each run (W16; reliability-design section 9, step 3;
// code-generation Step 57): rate-count rows whose window ended more than 1 minute ago, renderer
// tickets more than 15 s old, and completion arrival rows more than 1 minute old. None of them
// holds file content; the ticket rows hold a session and file ID. The PostgreSQL form runs on the
// database's clock (`store/pg/expiry.ts`); the in-memory form below serves the dev and E2E profile.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import { DEAD_TICKET_MS } from "@/units/document-intake/render/permits";
import { RATE_WINDOW_MS } from "@/units/document-intake/store/rateCount";
import { ARRIVAL_KEEP_MS } from "@/units/document-intake/telemetry/burst";

/** A rate-count row is deleted once its window ended this long ago. */
export const RATE_ROW_KEEP_MS = 60_000;

/** The rows one run expired. */
export interface Expired {
  readonly rateCounts: number;
  readonly tickets: number;
  readonly arrivals: number;
}

/** What the clean-up job expires. */
export interface IntakeExpirer {
  /** Expires every row past its time at `now`. */
  expire(now: number): Promise<Result<Expired>>;
}

/** The parts of the in-memory profile that keep expiring rows. */
export interface InMemoryExpiring {
  readonly rateCounter?: { expire(before: number): number };
  readonly permits?: { expireTickets(before: number): number };
  readonly arrivals?: { expire(before: number): number };
}

/** The in-memory expirer over the dev profile's rate count, permits and arrival log. */
export class InMemoryExpirer implements IntakeExpirer {
  constructor(private readonly parts: InMemoryExpiring) {}

  async expire(now: number): Promise<Result<Expired>> {
    return ok({
      // A window that started at w ended at w + 1 minute; it goes 1 minute after that.
      rateCounts: this.parts.rateCounter?.expire(now - RATE_ROW_KEEP_MS) ?? 0,
      tickets: this.parts.permits?.expireTickets(now - DEAD_TICKET_MS) ?? 0,
      arrivals: this.parts.arrivals?.expire(now - ARRIVAL_KEEP_MS) ?? 0,
    });
  }
}

/** The window length, re-exported for the expiry test. */
export { RATE_WINDOW_MS };
