import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type {
  BillAnalysis,
  FindingsReport,
  StoreConsentedRecordOutput,
} from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import type { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import { ids } from "@/contracts/server/schemas/primitives";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import { buildRecord } from "@/units/feedback-insights/record/recordBuilder";
import {
  SESSION_ROW_KEY,
  type SessionFeedbackStore,
} from "@/units/feedback-insights/session/sessionFeedbackStore";
import { isClockOutOfBounds, type RecordWriter } from "@/units/feedback-insights/store/recordStore";
import type { FeedbackReasonCode } from "@/units/feedback-insights/telemetry/labels";

/*
 * ConsentedRecordWriter (functional spec W5; BR4.1, BR5.9, BR5.10, BR5.15; NFR3.3; CN-32, CN-34;
 * plan Step 18). One call is one attempt with one 10 s answer limit:
 *   - it enters the late-write guard with `beginWrite` before its first read, and refuses with
 *     STORE_FAILED and no log once deletion of the session has started (S20);
 *   - it leaves the guard with `endWrite` only once every store call it started has settled, even
 *     after it has answered at 10 s, so session deletion always runs after its last write (S19);
 *   - the three reads run in parallel with a 5 s limit each and no retry; a late answer is dropped;
 *   - every store call has its own 8 s limit; no call starts once the attempt has answered;
 *   - the one record ID is the session's token, saved with insert-if-absent, so retries and
 *     overlapping attempts write one record (BR5.9);
 *   - the closed marker is read as the last step before the record write, so a deletion that
 *     started after the token write stores nothing (session-privacy security-design section 7).
 * A success logs nothing (BR8.2); a failure logs `unit.failure` with step `consented-record` and
 * its reason code (`clock-out-of-bounds` when the store refuses a time value, R-18), and answers
 * STORE_FAILED. The only retries are session-privacy's.
 */

/** The answer limit of one attempt (NFR3.3; CONSENTED_RECORD_POLICY). */
export const ATTEMPT_LIMIT_MS = 10_000;
/** The limit of each extract read (CN-34). */
export const EXTRACT_LIMIT_MS = 5_000;
/** The limit of each store call inside the attempt (functional spec W5). */
export const STORE_CALL_LIMIT_MS = 8_000;

/** What the writer needs, injected so tests control every part. */
export interface ConsentedRecordWriterDeps {
  readonly sessions: SessionFeedbackStore;
  readonly guard: LateWriteGuard;
  readonly caseReader: Pick<BillAnalysis, "consentedExtract">;
  readonly findingsReader: Pick<FindingsReport, "consentedExtract">;
  readonly writer: Pick<RecordWriter, "storeRecord">;
  readonly clock: FeedbackClock;
}

/** C12 `storeConsentedRecord`. */
export interface ConsentedRecordWriter {
  storeConsentedRecord(sessionId: SessionId): Promise<Result<StoreConsentedRecordOutput>>;
}

/** A fresh record ID: 128 secure random bits, derived from nothing (BR5.9; TS-4). */
export function newRecordId(): string {
  return newId("JobId").slice("job_".length);
}

const TIMED_OUT = Symbol("timed-out");

/** A failure the attempt answers with its reason code. */
class AttemptFailure {
  constructor(readonly reasonCode: FeedbackReasonCode) {}
}

/** The answer STORE_FAILED; the reason is never logged. */
const storeFailed = () => fail("STORE_FAILED", "consented record not stored");

/** Creates the ConsentedRecordWriter. */
export function createConsentedRecordWriter(
  deps: ConsentedRecordWriterDeps,
): ConsentedRecordWriter {
  const { sessions, guard, caseReader, findingsReader, writer, clock } = deps;

  async function attempt(
    sessionId: SessionId,
    state: { answered: boolean; phase: FeedbackReasonCode },
    track: (call: Promise<unknown>) => void,
  ): Promise<StoreConsentedRecordOutput | AttemptFailure> {
    const limited = <T>(call: Promise<T>, ms: number) => within(call, ms);
    const store = <T>(start: () => Promise<T>) => {
      if (state.answered) throw new AttemptFailure("write-failed");
      const call = start();
      track(call);
      return limited(call, STORE_CALL_LIMIT_MS);
    };

    // 1. The three reads, in parallel, 5 s each, no retry (CN-34).
    state.phase = "extract-failed";
    const [caseRead, findingsRead, ratingsRead, planRead] = await Promise.all([
      limited(caseReader.consentedExtract(sessionId), EXTRACT_LIMIT_MS),
      limited(findingsReader.consentedExtract(sessionId), EXTRACT_LIMIT_MS),
      limited(sessions.ratings.list(sessionId, { deadlineMs: EXTRACT_LIMIT_MS }), EXTRACT_LIMIT_MS),
      limited(
        sessions.plan.find(sessionId, SESSION_ROW_KEY, { deadlineMs: EXTRACT_LIMIT_MS }),
        EXTRACT_LIMIT_MS,
      ),
    ]);
    // 2. No case: nothing to store, no write and no line (BR5.15).
    if (caseRead !== TIMED_OUT && !caseRead.ok && caseRead.error.code === "NOT_FOUND") {
      return { stored: false, reason: "nothing-to-store" };
    }
    if (
      caseRead === TIMED_OUT ||
      !caseRead.ok ||
      findingsRead === TIMED_OUT ||
      !findingsRead.ok ||
      ratingsRead === TIMED_OUT ||
      !ratingsRead.ok ||
      planRead === TIMED_OUT ||
      !planRead.ok
    ) {
      return new AttemptFailure("extract-failed");
    }
    if (state.answered) return new AttemptFailure("extract-failed");

    // 3. Build and check the record in memory (section 6.1).
    state.phase = "schema-failed";
    const built = buildRecord({
      caseExtract: caseRead.value,
      findings: findingsRead.value.findings,
      ratings: ratingsRead.value,
      ...(planRead.value === undefined ? {} : { planAnswer: planRead.value.answer }),
      recordId: newRecordId(),
      nowMs: clock.now(),
    });
    if (!built.ok) return new AttemptFailure("schema-failed");

    // 4. The token: the first attempt's record ID wins (BR5.9).
    state.phase = "write-failed";
    const token = await store(() =>
      sessions.token.insertIfAbsentIfOpen(
        sessionId,
        SESSION_ROW_KEY,
        { sessionId, recordId: built.value.record.recordId },
        { deadlineMs: STORE_CALL_LIMIT_MS },
      ),
    );
    if (token === TIMED_OUT || !token.ok) return new AttemptFailure("write-failed");
    const recordId = token.value.value.recordId;
    const record = { ...built.value.record, recordId };
    const groups = built.value.groups.map((row) => ({ ...row, recordId }));

    // 5. The closed marker, read as the last step before the record write (session-privacy
    // security-design section 7): a deletion that started after the token write stores nothing.
    // The writer role's own 4 s server limit bounds a record write already under way (R-11).
    const closed = await store(() =>
      sessions.store.isClosed(sessionId, { deadlineMs: STORE_CALL_LIMIT_MS }),
    );
    if (closed === TIMED_OUT || !closed.ok || closed.value) {
      return new AttemptFailure("write-failed");
    }

    // 6. The record, insert-if-absent on the record ID: a stored ID is not written again.
    const stored = await store(() => writer.storeRecord(record, groups));
    if (stored === TIMED_OUT) return new AttemptFailure("write-failed");
    // A refused time value is logged under its own code, so the store-clock alert fires (R-18).
    if (!stored.ok) {
      return new AttemptFailure(
        isClockOutOfBounds(stored) ? "clock-out-of-bounds" : "write-failed",
      );
    }
    return { stored: true };
  }

  async function storeOnce(sessionId: SessionId): Promise<Result<StoreConsentedRecordOutput>> {
    // Deletion has started: refuse at once, with no log and no write (S20).
    if (!guard.beginWrite(sessionId).ok) return storeFailed();
    const state: { answered: boolean; phase: FeedbackReasonCode } = {
      answered: false,
      phase: "extract-failed",
    };
    const calls: Promise<unknown>[] = [];
    const track = (call: Promise<unknown>) => void calls.push(call.catch(() => undefined));
    const running = attempt(sessionId, state, track).catch((error: unknown) =>
      error instanceof AttemptFailure ? error : new AttemptFailure(state.phase),
    );
    // The guard is left only once the attempt and every store call it started have settled.
    void running.then(() => Promise.all(calls)).finally(() => guard.endWrite(sessionId));

    const outcome = await within(running, ATTEMPT_LIMIT_MS);
    const reasonCode = state.phase;
    state.answered = true;
    if (outcome === TIMED_OUT || outcome instanceof AttemptFailure) {
      const code = outcome === TIMED_OUT ? reasonCode : outcome.reasonCode;
      log("unit.failure", { code: "STORE_FAILED", step: "consented-record", reasonCode: code });
      return storeFailed();
    }
    return ok(outcome);
  }

  return Object.freeze({
    async storeConsentedRecord(sessionId: SessionId): Promise<Result<StoreConsentedRecordOutput>> {
      if (!ids.SessionId.safeParse(sessionId).success) {
        return fail("VALIDATION_FAILED", "sessionId");
      }
      return storeOnce(sessionId);
    },
  });
}

/** `call`, or TIMED_OUT once `ms` have passed; the timer never keeps the process alive. */
function within<T>(call: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([call, limit]).finally(() => clearTimeout(timer));
}
