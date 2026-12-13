import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import type {
  BillAnalysis,
  ClearRatingInput,
  FeedbackInsights,
  FindingsReport,
  RateFindingInput,
  RecordPlanInput,
  StoreConsentedRecordOutput,
} from "@/contracts/types/interfaces/units";
import type { GroupedRatings } from "@/contracts/types/shapes";
import { internal } from "@/contracts/server/errors/result";
import type { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { log, logFault } from "@/contracts/server/log/logger";
import type { GuardedSessionStore } from "@/contracts/server/store/guardedSessionStore";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import {
  createConsentedRecordWriter,
  type ConsentedRecordWriter,
} from "@/units/feedback-insights/consent/consentedRecordWriter";
import { createDeletionJob } from "@/units/feedback-insights/deletion/deletionJob";
import {
  createFeedbackService,
  type FeedbackService,
} from "@/units/feedback-insights/feedback/feedbackService";
import {
  createInsuranceCounter,
  type InsuranceCounter,
} from "@/units/feedback-insights/insurance/insuranceCounter";
import {
  createSessionDataDeleter,
  type SessionDataDeleter,
} from "@/units/feedback-insights/session/sessionDataDeleter";
import {
  createQualityViewQuery,
  type QualityViewQuery,
} from "@/units/feedback-insights/quality/qualityViewQuery";
import { createSessionFeedbackStore } from "@/units/feedback-insights/session/sessionFeedbackStore";
import type { RecordStore } from "@/units/feedback-insights/store/recordStore";

/*
 * The feedback-insights unit (U7), the C12 facade (contract-summary.md C12; change notes CN-24 to
 * CN-26, CN-32, CN-33). Every operation checks its input with its strict contracts schema first and
 * returns a `Result`; nothing throws across the boundary, and an unexpected fault becomes INTERNAL,
 * logged without its message (contracts BR1.5). Plan Step 11 wired the ratings, the plan answer,
 * the Insurance Check and session deletion; plan Step 18 wires `storeConsentedRecord`,
 * `groupedRatings` and the deletion job. The store attempt and the deletion job log their own
 * failures with their step and reason code, so the facade adds no second line for them, and a
 * refused attempt after deletion started logs nothing at all (S20).
 */

/** What the unit is built with (logical-components.md). */
export interface FeedbackInsightsDeps {
  /** feedback-insights's own guarded session store (CN-35). */
  readonly sessionStore: GuardedSessionStore;
  /** The in-process late-write guard (contracts BR5.9; CN-36). */
  readonly guard: LateWriteGuard;
  /** The record store, through its four role clients (security design, section 2). */
  readonly records: RecordStore;
  /** bill-analysis (C10): the case view and the consented extract. */
  readonly caseReader: Pick<BillAnalysis, "viewCase" | "consentedExtract">;
  /** findings-report (C11): the consented extract. */
  readonly findingsReader: Pick<FindingsReport, "consentedExtract">;
  readonly clock: FeedbackClock;
}

export {
  DELETION_JOB_INTERVAL_SECONDS,
  DELETION_JOB_NAME,
} from "@/units/feedback-insights/deletion/deletionJob";

/** Runs `body`, turning a thrown fault into INTERNAL (contracts BR1.5). */
async function guardedCall<T>(body: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    const result = await body();
    if (!result.ok) log("unit.failure", { code: result.error.code });
    return result;
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}

/** Runs `body`, turning a thrown fault into INTERNAL; the body logs its own failures. */
async function quietCall<T>(body: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await body();
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}

/** The C12 facade. */
export class FeedbackInsightsUnit implements FeedbackInsights {
  private readonly feedback: FeedbackService;
  private readonly insurance: InsuranceCounter;
  private readonly deleter: SessionDataDeleter;
  private readonly consented: ConsentedRecordWriter;
  private readonly quality: QualityViewQuery;

  /** The consented-record deletion: 90 days from the storing hour, every minute (CN-24). */
  readonly deletionJob: ScheduledJob;

  constructor(deps: FeedbackInsightsDeps) {
    const sessions = createSessionFeedbackStore(deps.sessionStore);
    const { guard, clock } = deps;
    this.feedback = createFeedbackService({
      sessions,
      guard,
      findingsReport: deps.findingsReader,
      clock,
    });
    this.insurance = createInsuranceCounter({
      sessions,
      guard,
      billAnalysis: deps.caseReader,
      writer: deps.records,
      clock,
    });
    this.deleter = createSessionDataDeleter({ sessions, guard, clock });
    this.consented = createConsentedRecordWriter({
      sessions,
      guard,
      caseReader: deps.caseReader,
      findingsReader: deps.findingsReader,
      writer: deps.records,
      clock,
    });
    this.quality = createQualityViewQuery({ reader: deps.records, clock });
    const job = createDeletionJob({ deletion: deps.records, clock });
    this.deletionJob = Object.freeze({
      name: job.name,
      schedule: job.schedule,
      intervalSeconds: job.intervalSeconds,
      run: () => quietCall(() => job.run()),
    });
  }

  rateFinding(input: RateFindingInput): Promise<Result<void>> {
    return guardedCall(() => this.feedback.rateFinding(input));
  }

  clearRating(input: ClearRatingInput): Promise<Result<void>> {
    return guardedCall(() => this.feedback.clearRating(input));
  }

  recordPlan(input: RecordPlanInput): Promise<Result<void>> {
    return guardedCall(() => this.feedback.recordPlan(input));
  }

  addInsuranceInterest(sessionId: SessionId): Promise<Result<{ counted: boolean }>> {
    return guardedCall(() => this.insurance.addInsuranceInterest(sessionId));
  }

  storeConsentedRecord(sessionId: SessionId): Promise<Result<StoreConsentedRecordOutput>> {
    return quietCall(() => this.consented.storeConsentedRecord(sessionId));
  }

  groupedRatings(): Promise<Result<GroupedRatings>> {
    return guardedCall(() => this.quality.groupedRatings());
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return guardedCall(() => this.deleter.deleteSessionData(sessionId));
  }

  listSessionKeyedEntities(): readonly string[] {
    return this.deleter.listSessionKeyedEntities();
  }
}
