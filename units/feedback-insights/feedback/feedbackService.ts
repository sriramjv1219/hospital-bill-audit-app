import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FindingId, SessionId } from "@/contracts/types/ids";
import type {
  ClearRatingInput as ClearRatingInputType,
  FindingsReport,
  RateFindingInput as RateFindingInputType,
  RecordPlanInput as RecordPlanInputType,
} from "@/contracts/types/interfaces/units";
import { fail, internal, okVoid } from "@/contracts/server/errors/result";
import type { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import {
  ClearRatingInput,
  RateFindingInput,
  RecordPlanInput,
} from "@/contracts/server/schemas/operations";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import type { FindingRating } from "@/units/feedback-insights/model/sessionRows";
import {
  SESSION_ROW_KEY,
  type SessionFeedbackStore,
} from "@/units/feedback-insights/session/sessionFeedbackStore";

/*
 * FeedbackService (functional spec W1 and W2; plan Step 9): the family's rating of a finding, the
 * clearing of a rating and the plan answer. Every write goes through the in-process late-write
 * guard and the guarded session store, so once deletion of the session has started no write lands
 * (BR4.1, contracts BR5.9). Nothing here keeps a time or logs a value.
 */

/** What the service needs, injected so tests control every part. */
export interface FeedbackServiceDeps {
  readonly sessions: SessionFeedbackStore;
  readonly guard: LateWriteGuard;
  /** findings-report's consented extract (C11): the session's finding IDs (BR1.2). */
  readonly findingsReport: Pick<FindingsReport, "consentedExtract">;
  readonly clock: FeedbackClock;
}

/** The three family feedback operations of C12. */
export interface FeedbackService {
  rateFinding(input: RateFindingInputType): Promise<Result<void>>;
  clearRating(input: ClearRatingInputType): Promise<Result<void>>;
  recordPlan(input: RecordPlanInputType): Promise<Result<void>>;
}

/** Runs `write` inside the guard; a thrown fault becomes `INTERNAL` and the guard is left. */
async function guarded(
  guard: LateWriteGuard,
  sessionId: SessionId,
  write: () => Promise<Result<void>>,
): Promise<Result<void>> {
  try {
    return await guard.run(sessionId, write);
  } catch {
    return internal("feedback write failed");
  }
}

/** Creates the FeedbackService. */
export function createFeedbackService(deps: FeedbackServiceDeps): FeedbackService {
  const { sessions, guard, findingsReport } = deps;

  /** `NOT_FOUND` unless the finding is one of the session's own (BR1.2); a failed read is INTERNAL. */
  async function ownFinding(sessionId: SessionId, findingId: FindingId): Promise<Result<void>> {
    const extract = await findingsReport.consentedExtract(sessionId);
    if (!extract.ok) {
      return extract.error.code === "NOT_FOUND"
        ? fail("NOT_FOUND", "finding not found")
        : internal("findings read failed");
    }
    return extract.value.findings.some((finding) => finding.findingId === findingId)
      ? okVoid()
      : fail("NOT_FOUND", "finding not found");
  }

  return Object.freeze({
    async rateFinding(input: RateFindingInputType): Promise<Result<void>> {
      const parsed = RateFindingInput.safeParse(input);
      if (!parsed.success) return fail("VALIDATION_FAILED", "rateFinding input");
      const { sessionId, findingId, rating, fixedReason } = parsed.data;
      return guarded(guard, sessionId, async () => {
        const own = await ownFinding(sessionId, findingId);
        if (!own.ok) return own;
        const row: FindingRating = {
          sessionId,
          findingId,
          rating,
          ...(fixedReason === undefined ? {} : { fixedReason }),
        };
        // Keyed by the finding, so a second rating replaces the first with its reason (BR1.4).
        return sessions.ratings.putIfOpen(sessionId, findingId, row);
      });
    },

    async clearRating(input: ClearRatingInputType): Promise<Result<void>> {
      const parsed = ClearRatingInput.safeParse(input);
      if (!parsed.success) return fail("VALIDATION_FAILED", "clearRating input");
      const { sessionId, findingId } = parsed.data;
      return guarded(guard, sessionId, async () => {
        const own = await ownFinding(sessionId, findingId);
        if (!own.ok) return own;
        const removed = await sessions.ratings.removeIfOpen(sessionId, findingId);
        // Success whether or not a rating existed (BR1.5).
        return removed.ok ? okVoid() : removed;
      });
    },

    async recordPlan(input: RecordPlanInputType): Promise<Result<void>> {
      const parsed = RecordPlanInput.safeParse(input);
      if (!parsed.success) return fail("VALIDATION_FAILED", "recordPlan input");
      const { sessionId, answer } = parsed.data;
      // One row per session, replaced by a later answer (BR2.2). No report is needed.
      return guarded(guard, sessionId, () =>
        sessions.plan.putIfOpen(sessionId, SESSION_ROW_KEY, { sessionId, answer }),
      );
    },
  });
}
