import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  CHECK_RUN_SCHEMA_VERSION,
  CheckRunRecord,
  type CheckOutcomeRecord,
} from "@/units/bill-analysis/model/checks";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import { SessionQueue } from "@/units/bill-analysis/store/sessionQueue";

/** A check run before it is given its run number. */
export type CheckRunDraft = Omit<CheckRunRecord, "runNumber">;

/** Code-point order, the same on every machine (BR6.11). */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Outcomes sorted by check ID and each outcome's results by result key (W5 step 7; BR6.11). */
export function sortedOutcomes(outcomes: readonly CheckOutcomeRecord[]): CheckOutcomeRecord[] {
  return [...outcomes]
    .sort((a, b) => byText(a.checkId, b.checkId))
    .map((o) => ({
      ...o,
      results: [...o.results].sort((a, b) => byText(a.resultKey, b.resultKey)),
    }));
}

/**
 * The check runs' storage (security-design.md section 5; plan Step 23). Each run is stored whole
 * per session and run number in one conditional write (on the absence of the closed-session
 * marker), with its outcomes sorted by check ID and their results by result key.
 *
 * - **Run numbers increase.** The next number is taken and the run written inside the session's
 *   queue, so two runs at once never get the same number and never overwrite each other.
 * - **Deletion never leaves a run behind.** The queue is the one the facade's deletion uses
 *   (`SessionQueue`): a deletion waits for a run write under way and then sweeps, and a write
 *   queued after it gets `SESSION_INVALID` from the store's marker (BR16.2; contracts BR5.9).
 * - **Session first.** Every read takes the session ID; a run of another session is `NOT_FOUND`,
 *   like a missing one (contracts BR3.3).
 */
export class CheckRunRepository {
  constructor(
    private readonly store: BillAnalysisStore,
    private readonly queue: SessionQueue = new SessionQueue(),
  ) {}

  /** Stores a new run with the next run number and returns it as stored. */
  record(sessionId: SessionId, draft: CheckRunDraft): Promise<Result<CheckRunRecord>> {
    return this.queue.run(sessionId, async () => {
      if (draft.sessionId !== sessionId) return fail("INTERNAL", "check run of another session");
      const runs = await this.store.listCheckRuns(sessionId);
      if (!runs.ok) return runs;
      const last = runs.value.reduce((max, r) => Math.max(max, r.runNumber), 0);
      const parsed = CheckRunRecord.safeParse({
        ...draft,
        runNumber: last + 1,
        outcomes: sortedOutcomes(draft.outcomes),
      });
      if (!parsed.success) return fail("INTERNAL", "check run did not match its shape");
      const written = await this.store.putCheckRun(sessionId, parsed.data);
      if (!written.ok) return written;
      return ok(parsed.data);
    });
  }

  /** One run of the session; `NOT_FOUND` when the session has no such run. */
  async get(sessionId: SessionId, runNumber: number): Promise<Result<CheckRunRecord>> {
    const stored = await this.store.getCheckRun(sessionId, runNumber);
    if (!stored.ok) return stored;
    return this.parse(sessionId, stored.value);
  }

  /** Every check run of the session, by run number (earlier skeleton runs are left out). */
  async list(sessionId: SessionId): Promise<Result<CheckRunRecord[]>> {
    const stored = await this.store.listCheckRuns(sessionId);
    if (!stored.ok) return stored;
    const out: CheckRunRecord[] = [];
    for (const run of stored.value) {
      if (run.schemaVersion !== CHECK_RUN_SCHEMA_VERSION) continue;
      const parsed = this.parse(sessionId, run);
      if (!parsed.ok) return parsed;
      out.push(parsed.value);
    }
    return ok(out);
  }

  private parse(sessionId: SessionId, stored: unknown): Result<CheckRunRecord> {
    const parsed = CheckRunRecord.safeParse(stored);
    if (!parsed.success) return fail("INTERNAL", "stored check run did not match its shape");
    if (parsed.data.sessionId !== sessionId) return fail("NOT_FOUND", "no such check run");
    return ok(parsed.data);
  }
}
