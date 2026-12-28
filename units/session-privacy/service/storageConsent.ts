// `recordStorageConsent` (C7; W15; BR8.1, BR8.2; CN-SP8; code-generation Step 20). Accepted only
// once case-processing `progress` answers `reportReady`; before that, or with no job,
// GATE_NOT_PASSED. The latest answer replaces the earlier one until the session ends; it is not
// locked by the upload lock. No answer counts as no. The value is never logged.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { RecordStorageConsentInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { RecordStorageConsentInput as RecordStorageConsentSchema } from "@/contracts/server/schemas/operations";
import {
  capped,
  guarded,
  isActive,
  type ServiceContext,
} from "@/units/session-privacy/service/context";
import { writeWithRedecide } from "@/units/session-privacy/store/store";

/** `progress`'s own limit as this unit waits for it (the store-call limit). */
const PROGRESS_LIMIT_MS = 5_000;

/** `recordStorageConsent` (W15). */
export function recordStorageConsent(
  context: ServiceContext,
  raw: RecordStorageConsentInput,
): Promise<Result<void>> {
  return guarded(RecordStorageConsentSchema, raw, async (input) => {
    const progress = await capped(
      PROGRESS_LIMIT_MS,
      () => context.peers.caseProcessing.progress(input.sessionId),
      undefined,
      "STORE_UNAVAILABLE",
    );
    if (!progress.ok) {
      return progress.error.code === "NOT_FOUND"
        ? fail("GATE_NOT_PASSED", "no report yet")
        : progress;
    }
    if (!progress.value.reportReady) return fail("GATE_NOT_PASSED", "the report is not ready");
    const written = await writeWithRedecide(context.store, input.sessionId, (view) => {
      if (!isActive(view)) return { answer: fail("SESSION_INVALID", "session missing or ended") };
      if (!view.consent) return { answer: fail("GATE_NOT_PASSED", "no consent record") };
      const consent = {
        ...view.consent,
        storageConsent: input.keep ? ("yes" as const) : ("no" as const),
        storageDecidedAt: context.clock.now(),
      };
      return { write: { consent }, then: undefined };
    });
    if (!written.ok) return written;
    log("session.storage-answer");
    return ok(undefined);
  });
}
