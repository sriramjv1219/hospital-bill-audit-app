import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { BillAnalysis } from "@/contracts/types/interfaces/units";
import { fail, internal, ok } from "@/contracts/server/errors/result";
import type { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { ids } from "@/contracts/server/schemas/primitives";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import {
  SESSION_ROW_KEY,
  type SessionFeedbackStore,
} from "@/units/feedback-insights/session/sessionFeedbackStore";
import type { RecordWriter } from "@/units/feedback-insights/store/recordStore";

/*
 * InsuranceCounter (functional spec W3; plan Step 9): counts the session once in the Insurance Check
 * total when its case is cashless or reimbursement. The flag is inserted first; only the call that
 * inserted it raises the total, so two clicks at the same moment count once (BR3.2). If the raise
 * fails, the flag is removed so a retry can count (BR3.3). Nothing else is written (BR3.4).
 */

/** The payment modes that count (BR3.1). */
export const COUNTED_PAYMENT_MODES: readonly string[] = Object.freeze([
  "cashless",
  "reimbursement",
]);

/** What the counter needs, injected so tests control every part. */
export interface InsuranceCounterDeps {
  readonly sessions: SessionFeedbackStore;
  readonly guard: LateWriteGuard;
  /** bill-analysis's case view (C10): the payment mode (BR3.1). */
  readonly billAnalysis: Pick<BillAnalysis, "viewCase">;
  readonly writer: Pick<RecordWriter, "incrementInsuranceTotal">;
  readonly clock: FeedbackClock;
}

/** C12 `addInsuranceInterest`. */
export interface InsuranceCounter {
  addInsuranceInterest(sessionId: SessionId): Promise<Result<{ counted: boolean }>>;
}

/** Creates the InsuranceCounter. */
export function createInsuranceCounter(deps: InsuranceCounterDeps): InsuranceCounter {
  const { sessions, guard, billAnalysis, writer } = deps;
  const notCounted = ok({ counted: false });

  async function count(sessionId: SessionId): Promise<Result<{ counted: boolean }>> {
    const view = await billAnalysis.viewCase(sessionId);
    if (!view.ok)
      return view.error.code === "NOT_FOUND" ? notCounted : internal("case read failed");
    const mode = view.value.paymentMode?.value;
    if (mode === undefined || !COUNTED_PAYMENT_MODES.includes(mode)) return notCounted;
    const flag = await sessions.interest.insertIfAbsentIfOpen(sessionId, SESSION_ROW_KEY, {
      sessionId,
    });
    if (!flag.ok) return flag;
    if (!flag.value.inserted) return notCounted;
    const raised = await writer.incrementInsuranceTotal().catch(() => internal("increment failed"));
    if (raised.ok) return ok({ counted: true });
    // Undo the flag so the session stays uncounted and a retry can count (BR3.3).
    await sessions.interest.removeIfOpen(sessionId, SESSION_ROW_KEY).catch(() => undefined);
    return internal("increment failed");
  }

  return Object.freeze({
    async addInsuranceInterest(sessionId: SessionId): Promise<Result<{ counted: boolean }>> {
      if (!ids.SessionId.safeParse(sessionId).success) {
        return fail("VALIDATION_FAILED", "sessionId");
      }
      try {
        return await guard.run(sessionId, () => count(sessionId));
      } catch {
        return internal("insurance interest failed");
      }
    },
  });
}
