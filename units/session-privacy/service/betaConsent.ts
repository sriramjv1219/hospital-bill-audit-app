// `recordBetaConsent` (C7; W7; BR2.4, BR9.1, BR9.2; CN-SP7; code-generation Step 20). Only while the
// closed-beta switch is on (fixed off outside `test`, AC9.5.3); otherwise VALIDATION_FAILED. The
// beta text's version ID must be known; once locked, ANSWERS_LOCKED. Agree records a new random
// `BetaConsentId` (kept when the tester agrees again); decline records no ID. Either makes
// `betaAnswered` true. The answer lives inside the consent record, so the consent gate comes first.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { RecordBetaConsentInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { RecordBetaConsentInput as RecordBetaConsentSchema } from "@/contracts/server/schemas/operations";
import { guarded, isActive, type ServiceContext } from "@/units/session-privacy/service/context";
import { writeWithRedecide, type BetaRow } from "@/units/session-privacy/store/store";

/** `recordBetaConsent` (W7). */
export function recordBetaConsent(
  context: ServiceContext,
  raw: RecordBetaConsentInput,
): Promise<Result<void>> {
  return guarded(RecordBetaConsentSchema, raw, (input) => {
    if (!context.betaEnabled) {
      return Promise.resolve(fail("VALIDATION_FAILED", "the closed beta is off"));
    }
    return writeWithRedecide(context.store, input.sessionId, (view) => {
      if (!isActive(view)) return { answer: fail("SESSION_INVALID", "session missing or ended") };
      if (view.session.answersLockedAt !== undefined) {
        return { answer: fail("ANSWERS_LOCKED", "answers are locked") };
      }
      if (!context.isKnownText("beta", input.betaTextVersion)) {
        return { answer: fail("VALIDATION_FAILED", "unknown text version") };
      }
      const consent = view.consent;
      if (!consent || consent.processingConsent !== "given") {
        return { answer: fail("GATE_NOT_PASSED", "consent comes first") };
      }
      const decidedAt = context.clock.now();
      const keptId = consent.beta?.answer === "agree" ? consent.beta.betaConsentId : undefined;
      const beta: BetaRow = input.agree
        ? {
            answer: "agree",
            betaConsentId: keptId ?? newId("BetaConsentId"),
            betaTextVersion: input.betaTextVersion,
            decidedAt,
          }
        : { answer: "decline", betaTextVersion: input.betaTextVersion, decidedAt };
      return { write: { consent: { ...consent, beta } }, then: undefined };
    }).then((result) => (result.ok ? ok(undefined) : result));
  });
}
