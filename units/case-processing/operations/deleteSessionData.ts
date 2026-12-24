// `deleteSessionData` (C6 SessionDataOwner; functional-spec.md W12; BR9.1, BR2.7; NFR8.2;
// security-design sections 3 and 6; code-generation Step 19). Four steps, each one store step:
//   1. the closed-session marker, taken inside the session lock, so no start racing this deletion
//      can commit work after step 3 (and expired markers are removed);
//   2. cancel: queued and held jobs cancelled, `stopRequested` on a running one, answered at once;
//   3. every ProcessingJob, the SessionProcessing record and the rate counts of the session deleted;
//   4. deleted when nothing remains, otherwise STORE_UNAVAILABLE so session-privacy retries.
// There is no wait for a running worker: once the records are gone its fenced write is refused
// (BR5.3). A repeat on a deleted session answers deleted.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import { UNSCALED_DURATIONS_MS } from "@/contracts/server/config/processingConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { cancelSession } from "@/units/case-processing/operations/cancel";
import { guarded } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";

/** `deleteSessionData` (C6). */
export function deleteSessionData(
  context: OperationsContext,
  raw: unknown,
): Promise<Result<{ deleted: true }>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    const closed = await context.store.closeSession(
      sessionId,
      UNSCALED_DURATIONS_MS.closedSessionMarker,
    );
    if (!closed.ok) return closed;
    const cancelled = await cancelSession(context, sessionId);
    if (!cancelled.ok) return cancelled;
    const deleted = await context.store.deleteSessionRecords(sessionId);
    if (!deleted.ok) return deleted;
    const remaining = await context.store.remainingRecords(sessionId);
    if (!remaining.ok) return remaining;
    if (remaining.value > 0) {
      return fail("STORE_UNAVAILABLE", "session processing records remain after deletion");
    }
    return ok({ deleted: true as const });
  });
}
