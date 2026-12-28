// `recordConsent` (C7; W4; BR2.1, BR2.2, BR2.4; CN-SP4, CN-SP5; code-generation Step 20). The notice
// must have been shown and both version IDs must be known to the text catalogue's lookup; once the
// answers are locked, ANSWERS_LOCKED. One conditional write, decided again at most 3 times: a first
// answer creates the record; a later one replaces only the versions and the processing answer,
// keeping `noticeShownAt`, the beta answer and the storage answer.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { RecordConsentInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { RecordConsentInput as RecordConsentSchema } from "@/contracts/server/schemas/operations";
import { guarded, isActive, type ServiceContext } from "@/units/session-privacy/service/context";
import { writeWithRedecide, type ConsentRow } from "@/units/session-privacy/store/store";

/** `recordConsent` (W4). */
export function recordConsent(
  context: ServiceContext,
  raw: RecordConsentInput,
): Promise<Result<void>> {
  return guarded(RecordConsentSchema, raw, (input) =>
    writeWithRedecide(context.store, input.sessionId, (view) => {
      if (!isActive(view)) return { answer: fail("SESSION_INVALID", "session missing or ended") };
      if (view.session.answersLockedAt !== undefined) {
        return { answer: fail("ANSWERS_LOCKED", "answers are locked") };
      }
      const known =
        context.isKnownText("notice", input.noticeVersion) &&
        context.isKnownText("consentWording", input.consentWordingVersion);
      if (!input.noticeShown || !known) {
        return { answer: fail("VALIDATION_FAILED", "notice not shown or unknown text version") };
      }
      const now = context.clock.now();
      const existing = view.consent;
      const consent: ConsentRow = {
        ...(existing ?? { noticeShownAt: now, storageConsent: "unanswered" as const }),
        noticeVersion: input.noticeVersion,
        consentWordingVersion: input.consentWordingVersion,
        processingConsent: input.processingConsent ? "given" : "declined",
        processingDecidedAt: now,
      };
      return { write: { consent }, then: undefined };
    }),
  ).then((result) => (result.ok ? ok(undefined) : result));
}
