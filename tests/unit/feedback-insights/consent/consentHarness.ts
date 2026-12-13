// Shared set-up for the consented-record tests (plan Step 19): the Step 9 components of
// `logicHarness`, plus the ConsentedRecordWriter with a fake bill-analysis extract and a record
// writer whose calls can be slowed. Synthetic data only.
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { GuardedStoreDelay } from "@/contracts/server/store/guardedSessionStore";
import { createConsentedRecordWriter } from "@/units/feedback-insights/consent/consentedRecordWriter";
import type { StoredCaseRecord } from "@/units/feedback-insights/model/record";
import type { GroupRow } from "@/units/feedback-insights/model/storeRows";
import type { CaseExtract } from "@/units/feedback-insights/record/recordBuilder";
import { registerFeedbackInsightsLabels } from "@/units/feedback-insights/telemetry/labels";
import { setup } from "@/tests/unit/feedback-insights/logicHarness";
import { s5Input } from "@/tests/unit/feedback-insights/record/syntheticExtracts";

/** The clock the fake timers move (`Date.now` is faked with them). */
export const timerClock = { now: () => Date.now() };

/** What `consentSetup` accepts. */
export interface ConsentSetupOptions {
  readonly delay?: GuardedStoreDelay;
  readonly recordFault?: (operation: string) => ErrorCode | undefined;
  readonly offsetSeconds?: number;
}

/** The writer on in-memory stores, with hooks on the extract and the record write. */
export function consentSetup(options: ConsentSetupOptions = {}) {
  registerFeedbackInsightsLabels();
  const t = setup({ clock: timerClock, delay: options.delay, recordFault: options.recordFault });
  if (options.offsetSeconds !== undefined) t.records.setClockOffset(options.offsetSeconds);
  const extracts = new Map<string, CaseExtract>();
  let caseDelayMs = 0;
  let caseFault: ErrorCode | undefined;
  let storeDelayMs = 0;
  const caseReader = {
    consentedExtract: jest.fn(async (sessionId: SessionId): Promise<Result<CaseExtract>> => {
      if (caseDelayMs > 0) await new Promise((r) => setTimeout(r, caseDelayMs));
      if (caseFault) return fail(caseFault, "case fault");
      const extract = extracts.get(sessionId);
      return extract ? ok(structuredClone(extract)) : fail("NOT_FOUND", "no case");
    }),
  };
  const recordWriter = {
    storeRecord: jest.fn(async (record: StoredCaseRecord, groups: readonly GroupRow[]) => {
      const result = await t.records.storeRecord(record, groups);
      // A slow answer after the write has committed, as a timed-out commit (S9).
      if (storeDelayMs > 0) await new Promise((r) => setTimeout(r, storeDelayMs));
      return result;
    }),
  };
  const writer = createConsentedRecordWriter({
    sessions: t.sessions,
    guard: t.guard,
    caseReader: caseReader as never,
    findingsReader: t.findingsReport,
    writer: recordWriter,
    clock: timerClock,
  });
  return {
    ...t,
    writer,
    caseReader,
    recordWriter,
    /** A session with a built case (the S5 extract) and `count` findings. */
    consentedSession(count = 2) {
      const created = t.session(count);
      extracts.set(created.sessionId, s5Input().input.caseExtract);
      return created;
    },
    setExtract(sessionId: SessionId, extract: CaseExtract) {
      extracts.set(sessionId, extract);
    },
    slowCase(ms: number) {
      caseDelayMs = ms;
    },
    failCase(code: ErrorCode | undefined) {
      caseFault = code;
    },
    slowStoreAnswer(ms: number) {
      storeDelayMs = ms;
    },
  };
}
