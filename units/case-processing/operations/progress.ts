// `progress` (C9; functional-spec.md W9; BR6.1, BR6.2; D-CD2; NFR1.4; code-generation Step 19).
// One read of the session's processing record and jobs: no call to another unit, no write, and it
// never counts as session activity (the route marks it `activity: false`). A held follow-up is never
// shown; the job in front is.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { Progress } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { progressOf } from "@/units/case-processing/model/progressView";
import { guarded } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";

/** `progress` (C9). */
export function progress(context: OperationsContext, raw: unknown): Promise<Result<Progress>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    const view = await context.store.readSession(sessionId);
    if (!view.ok) return view;
    const shown = progressOf(
      view.value.processing,
      view.value.jobs,
      view.value.now,
      context.settings.durations,
    );
    return shown ? ok(shown) : fail("NOT_FOUND", "no job for this session");
  });
}
