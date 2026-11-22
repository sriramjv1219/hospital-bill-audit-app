import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import type {
  FeedbackInsights,
  RateFindingInput,
  RecordPlanInput,
} from "@/contracts/types/interfaces/units";
import { notImplemented, ok } from "@/contracts/server/errors/result";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { ids } from "@/contracts/server/schemas/primitives";
import { operation } from "@/contracts/standins/operation";

/**
 * The feedback-insights stand-in (C12, owner only): an empty owner that holds nothing, so
 * the deletion list can be derived from the registry from Bolt 1 (BR5.8). Deleting records
 * the closed marker and answers `deleted`; every other operation is `NOT_IMPLEMENTED`.
 */
export class FeedbackInsightsStandIn implements FeedbackInsights {
  private readonly guard = new LateWriteGuard();

  /** The 3-month consented-record deletion job; not implemented in the skeleton. */
  readonly deletionJob: ScheduledJob = Object.freeze({
    name: "consented-record-deletion",
    schedule: "daily",
    intervalSeconds: 86_400,
    run: async () => notImplemented(),
  });

  async rateFinding(input: RateFindingInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  async recordPlan(input: RecordPlanInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  async addInsuranceInterest(sessionId: SessionId): Promise<Result<{ counted: boolean }>> {
    void sessionId;
    return notImplemented();
  }

  async storeConsentedRecord(sessionId: SessionId): Promise<Result<{ stored: true }>> {
    void sessionId; // never called in the skeleton (functional-spec.md section 7)
    return notImplemented();
  }

  async groupedRatings(): Promise<Result<Record<string, unknown>>> {
    return notImplemented();
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      await this.guard.close(sid);
      return ok({ deleted: true as const });
    });
  }

  listSessionKeyedEntities(): readonly string[] {
    return ["FindingRating", "PlanAnswer", "InterestClickFlag"];
  }

  /** True once deletion of the session has started here (tests). */
  isClosed(sessionId: SessionId): boolean {
    return this.guard.isClosed(sessionId);
  }
}
