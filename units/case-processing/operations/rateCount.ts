// The rate count of the three C1 processing routes (security-design section 2; NFR7.3, NFR7.4;
// code-generation Step 19). Taken at the route boundary after the session check and before the
// operation: 30 calls a minute for the two `POST` routes together, 60 for `GET /progress`, then
// 429 RATE_LIMITED. One store statement per call; the window is a calendar minute rule and is never
// scaled. The follow-up `startJob` calls made by the change routes (CN-CP6) are not counted here.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { RATE_LIMITS, UNSCALED_DURATIONS_MS } from "@/contracts/server/config/processingConfig";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import type { RateGroup } from "@/units/case-processing/store/store";

/** Counts one call of `group` for the session; RATE_LIMITED past the group's limit. */
export async function checkRate(
  context: Pick<OperationsContext, "store">,
  sessionId: SessionId,
  group: RateGroup,
): Promise<Result<void>> {
  const counted = await context.store.countRate(sessionId, group, UNSCALED_DURATIONS_MS.rateWindow);
  if (!counted.ok) return counted;
  if (counted.value === "closed") return fail("SESSION_INVALID", "the session has ended");
  if (counted.value > RATE_LIMITS[group]) {
    return fail("RATE_LIMITED", "too many processing calls this minute");
  }
  return okVoid();
}
