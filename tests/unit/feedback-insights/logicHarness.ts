// Shared set-up for the feedback-insights business-logic tests (plan Step 10). Synthetic data only:
// made-up session and finding IDs, no bill content.
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { CheckId, FindingId, SessionId } from "@/contracts/types/ids";
import type { CaseView, ConsentedFinding } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import {
  InMemoryGuardedSessionStore,
  type GuardedStoreDelay,
} from "@/contracts/server/store/guardedSessionStore";
import { createFeedbackService } from "@/units/feedback-insights/feedback/feedbackService";
import { createInsuranceCounter } from "@/units/feedback-insights/insurance/insuranceCounter";
import { createRateLimiter } from "@/units/feedback-insights/ratelimit/rateLimiter";
import { createSessionDataDeleter } from "@/units/feedback-insights/session/sessionDataDeleter";
import { createSessionFeedbackStore } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { InMemoryRecordStore } from "@/units/feedback-insights/store/inMemoryRecordStore";

/** A clock the test moves by hand. */
export function manualClock(start = Date.UTC(2026, 0, 1, 12)) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

/** A synthetic consented finding with the given ID. */
export function finding(findingId: FindingId): ConsentedFinding {
  return {
    findingId,
    checkIds: ["chk_dup-01" as CheckId],
    category: "Pharmacy (drugs)",
    findingClass: "likely-error",
    confidence: "high",
    affectedAmount: 5_000,
    route: "ask-the-hospital",
    lineIds: [],
  } as ConsentedFinding;
}

/** A synthetic case view with the given payment mode. */
export function caseWith(paymentMode?: string): CaseView {
  return {
    billStageMismatch: false,
    ...(paymentMode === undefined
      ? {}
      : { paymentMode: { value: paymentMode, confidence: 0.9, confirmed: true } }),
  } as CaseView;
}

/** What `setup` accepts. */
export interface SetupOptions {
  readonly clock?: { now(): number };
  readonly delay?: GuardedStoreDelay;
  readonly sessionFault?: (operation: string) => ErrorCode | undefined;
  readonly recordFault?: (operation: string) => ErrorCode | undefined;
}

/** Builds every Step 9 component on in-memory stores, with fake findings-report and bill-analysis. */
export function setup(options: SetupOptions = {}) {
  const clock = options.clock ?? manualClock();
  const store = new InMemoryGuardedSessionStore("feedback-insights", {
    clock,
    delay: options.delay,
    fault: options.sessionFault,
  });
  const sessions = createSessionFeedbackStore(store);
  const guard = new LateWriteGuard();
  const records = new InMemoryRecordStore({ clock, fault: options.recordFault });
  const findingsBySession = new Map<string, FindingId[]>();
  const casesBySession = new Map<string, CaseView>();
  let extractFault: ErrorCode | undefined;
  let viewFault: ErrorCode | undefined;
  const findingsReport = {
    consentedExtract: jest.fn(
      async (sessionId: SessionId): Promise<Result<{ findings: ConsentedFinding[] }>> => {
        if (extractFault) return fail(extractFault, "extract fault");
        const own = findingsBySession.get(sessionId);
        if (!own) return fail("NOT_FOUND", "no report");
        return ok({ findings: own.map(finding) });
      },
    ),
  };
  const billAnalysis = {
    viewCase: jest.fn(async (sessionId: SessionId): Promise<Result<CaseView>> => {
      if (viewFault) return fail(viewFault, "view fault");
      const view = casesBySession.get(sessionId);
      return view ? ok(view) : fail("NOT_FOUND", "no case");
    }),
  };
  return {
    clock,
    store,
    sessions,
    guard,
    records,
    findingsReport,
    billAnalysis,
    feedback: createFeedbackService({ sessions, guard, findingsReport, clock }),
    insurance: createInsuranceCounter({
      sessions,
      guard,
      billAnalysis,
      writer: records,
      clock,
    }),
    limiter: createRateLimiter({ sessions, clock }),
    deleter: createSessionDataDeleter({ sessions, guard, clock }),
    /** A new session whose report holds `count` findings; answers the session and finding IDs. */
    session(count = 2): { sessionId: SessionId; findingIds: FindingId[] } {
      const sessionId = newId("SessionId");
      const findingIds = Array.from({ length: count }, () => newId("FindingId"));
      findingsBySession.set(sessionId, findingIds);
      return { sessionId, findingIds };
    },
    setCase(sessionId: SessionId, view: CaseView): void {
      casesBySession.set(sessionId, view);
    },
    failExtract(code: ErrorCode | undefined): void {
      extractFault = code;
    },
    failView(code: ErrorCode | undefined): void {
      viewFault = code;
    },
  };
}
