// Synthetic records for the case-processing store tests (code-generation Steps 10 and 14). IDs come
// from the contracts ID maker; no bill content exists anywhere in these records.
import type { JobId, SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import type {
  ProcessingJobRecord,
  SessionProcessingRecord,
} from "@/units/case-processing/model/records";
import { initialSteps } from "@/units/case-processing/model/steps";

/** A new synthetic session ID. */
export const sessionIdOf = (): SessionId => newId("SessionId") as SessionId;

/** A synthetic job record of `sessionId`. */
export function jobRecord(
  sessionId: SessionId,
  over: Partial<ProcessingJobRecord> = {},
): ProcessingJobRecord {
  const fromStep = over.fromStep ?? "read";
  return {
    jobId: newId("JobId") as JobId,
    sessionId,
    kind: "first",
    state: "queued",
    fromStep,
    steps: initialSteps(fromStep),
    runFileIds: [],
    originalsReleased: false,
    pagesAnswered: [],
    failedPages: 0,
    hasPhotoPages: false,
    resumeCount: 0,
    leaseToken: 0,
    stopRequested: false,
    releaseMarker: false,
    ...over,
  };
}

/** A synthetic SessionProcessing record. */
export function processingRecord(
  sessionId: SessionId,
  createdAt: number,
  over: Partial<SessionProcessingRecord> = {},
): SessionProcessingRecord {
  return {
    sessionId,
    rulesFromFallback: false,
    photoPagesSeen: false,
    revision: 0,
    createdAt,
    idleMs: 0,
    ...over,
  };
}
