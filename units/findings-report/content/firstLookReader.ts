import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { FirstLook } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { storeCall } from "@/units/findings-report/content/readCurrent";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/*
 * The FirstLookReader (W3; BR7.1 to BR7.4): the count, the topics and the bill's own figures of
 * the latest published first-look run, with no class, finding name or finding amount (D-US14).
 */

/** The first look, or NOT_FOUND before a first-look run has published. */
export async function readFirstLook(
  store: ReportStore,
  sessionId: SessionId,
): Promise<Result<FirstLook>> {
  const started = Date.now();
  const look = await storeCall(() => store.readFirstLook(sessionId));
  if (!look.ok) return look;
  if (!look.value) return fail("NOT_FOUND", "no first look yet");
  const l = look.value;
  log("first-look-served", { durationMs: Date.now() - started, runPurpose: "first-look" });
  return ok({
    count: l.count,
    topics: [...l.topics],
    ...(l.totalBilled !== undefined ? { totalBilled: l.totalBilled } : {}),
    ...(l.advancesPaid !== undefined ? { advancesPaid: l.advancesPaid } : {}),
    ...(l.balanceDue !== undefined ? { balanceDue: l.balanceDue } : {}),
    largestCategories: [...l.largestCategories],
  });
}
