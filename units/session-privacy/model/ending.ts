// The ending's steps and decisions (W11; BR6.1 to BR6.6; contracts BR5.7, BR5.10; CN-4). Pure: the
// runner (Group 2) writes each step's progress after it, and reads it back to resume.
import type { EndingProgress } from "@/contracts/types/shapes";
import { deletionList, type DeletionOwner } from "@/contracts/server/registry/sessionKeyed";

/** The steps of an ending, in their order (W11 steps 2 to 5). */
export const ENDING_STEPS = [
  "cancel-job",
  "consented-record",
  "owners-delete",
  "own-entries",
] as const;
/** One step of an ending. */
export type EndingStep = (typeof ENDING_STEPS)[number];

/** Store attempts for the consented record; the 4th failure drops it (BR6.3). */
export const CONSENTED_RECORD_MAX_ATTEMPTS = 4;

/** An owner's failed attempts before `alert.owner-delete-failed` (BR6.4). */
export const OWNER_ALERT_AFTER_ATTEMPTS = 6;

/** The owners asked to delete: every owner unit on the registry's deletion list (BR6.4; contracts BR5.2). */
export function deletionOwners(): DeletionOwner[] {
  return deletionList();
}

/** What the confirmed-owner checks read: the owners confirmed so far. */
export interface ConfirmedOwners {
  readonly ownersConfirmed: readonly string[];
}

/** The owners not yet confirmed, in the registry's order. */
export function pendingOwners(progress: ConfirmedOwners): DeletionOwner[] {
  return deletionOwners().filter((owner) => !progress.ownersConfirmed.includes(owner));
}

/** True only when every owner on the deletion list has confirmed (CN-SP12 `deletionConfirmed`). */
export function deleted(progress: ConfirmedOwners): boolean {
  return pendingOwners(progress).length === 0;
}

/**
 * The next step of an ending, never one already done (BR6.6): no cancel once `jobCancelled`, no
 * consented-record step once it is decided, no owner once confirmed; owners only after the job is
 * cancelled and the record step is decided (contracts BR5.7).
 */
export function nextStep(progress: EndingProgress): EndingStep {
  if (!progress.jobCancelled) return "cancel-job";
  if (progress.consentedRecordStep === "pending") return "consented-record";
  if (!deleted(progress)) return "owners-delete";
  return "own-entries";
}

/** What the consented-record step does now (W11 step 3). */
export type ConsentedRecordDecision = "not-needed" | "attempt" | "dropped";

/** What the consented-record decision reads. */
export interface ConsentedRecordInputs {
  readonly reason: EndingProgress["reason"];
  readonly discardRequested: boolean;
  /** The storage answer; `unanswered` counts as no (BR8.1). */
  readonly storageConsent: "unanswered" | "yes" | "no";
  /** Attempts counted so far. */
  readonly attempts: number;
}

/**
 * `not-needed` for a discard (reason or request) or any storage answer but yes; `dropped` once 4
 * attempts are counted; otherwise one more `attempt`, counted before it is made.
 */
export function consentedRecordDecision(inputs: ConsentedRecordInputs): ConsentedRecordDecision {
  if (inputs.reason === "discarded" || inputs.discardRequested) return "not-needed";
  if (inputs.storageConsent !== "yes") return "not-needed";
  return inputs.attempts >= CONSENTED_RECORD_MAX_ATTEMPTS ? "dropped" : "attempt";
}

/** What one store attempt answered. */
export type StoreAttemptAnswer =
  | { readonly ok: true; readonly stored: true }
  | { readonly ok: true; readonly stored: false; readonly reason: "nothing-to-store" }
  | { readonly ok: false };

/**
 * The step after an attempt counted as number `attempts`: `stored`, `not-needed` for
 * nothing-to-store, `dropped` when the 4th counted attempt failed, otherwise still `pending`.
 */
export function afterStoreAttempt(
  answer: StoreAttemptAnswer,
  attempts: number,
): EndingProgress["consentedRecordStep"] {
  if (answer.ok) return answer.stored ? "stored" : "not-needed";
  return attempts >= CONSENTED_RECORD_MAX_ATTEMPTS ? "dropped" : "pending";
}

/** True when an owner's failed attempt is the one that raises its alert, once per ending (BR6.4). */
export function ownerAlertDue(attempts: number, alreadyAlerted: boolean): boolean {
  return !alreadyAlerted && attempts >= OWNER_ALERT_AFTER_ATTEMPTS;
}
