// `isPreparing` (C9; functional-spec.md W9; BR6.3; D-US13; code-generation Step 19). True while the
// session has a queued, running or held job, which pauses session-privacy's idle timer. One read;
// no call to another unit, no write.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { isPreparing as anyPreparing } from "@/units/case-processing/model/progressView";
import { guarded } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";

/** `isPreparing` (C9). */
export function isPreparing(context: OperationsContext, raw: unknown): Promise<Result<boolean>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    const view = await context.store.readSession(sessionId);
    if (!view.ok) return view;
    return ok(anyPreparing(view.value.jobs));
  });
}
