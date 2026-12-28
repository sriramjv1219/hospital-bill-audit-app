// `preparationStatus` (C9; session-privacy change note CN-SP10; BR5.3, BR5.6; session-privacy
// code-generation Step 17). `preparing` is `isPreparing` (a job queued, running or held, BR6.3);
// `preparationEndedAt` is when the session last stopped having such a job, from
// `SessionProcessing.idleSince` (CN-CP10), absent while preparing and when no job ever ran. One
// read; no call to another unit, no write.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { PreparationStatus } from "@/contracts/types/interfaces/units";
import { ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { isPreparing as anyPreparing } from "@/units/case-processing/model/progressView";
import { guarded } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";

/** `preparationStatus` (C9). */
export function preparationStatus(
  context: OperationsContext,
  raw: unknown,
): Promise<Result<PreparationStatus>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    const view = await context.store.readSession(sessionId);
    if (!view.ok) return view;
    const preparing = anyPreparing(view.value.jobs);
    const endedAt = view.value.processing?.idleSince;
    if (preparing || endedAt === undefined) return ok({ preparing });
    return ok({ preparing, preparationEndedAt: new Date(endedAt).toISOString() });
  });
}
