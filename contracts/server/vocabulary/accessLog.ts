import "server-only";

/*
 * The fixed lists of the access log (rules-access entities.md AccessLogEntry; BR11.5), moved here
 * from `vocabulary.ts` with no change of meaning (test-set-quality code-generation Q6 A; change
 * note CN-42). `vocabulary.ts` is in the check-logic digest; this file is not, so adding an action
 * or a target type never changes the digest. `vocabulary.ts` re-exports both lists for every
 * existing importer.
 */

/** The fixed access-log actions (rules-access entities.md AccessLogEntry.action; BR11.5). */
export const ACCESS_LOG_ACTIONS = [
  "read",
  "write",
  "list",
  "export",
  "sign-in",
  "sign-in-refused",
  "sign-out",
  "account-added",
  "roles-changed",
  "account-deactivated",
  "account-activated",
  "subject-replaced",
  "role-denied",
  // test-set-quality CN-TQ5 (change note CN-42): the start of an export archive download.
  "download",
] as const;
/** An access-log action. */
export type AccessLogAction = (typeof ACCESS_LOG_ACTIONS)[number];

/** The fixed access-log target types (rules-access entities.md AccessLogEntry.targetType). */
export const ACCESS_LOG_TARGET_TYPES = [
  "test-bill",
  "label",
  "reconciliation",
  "answer-key",
  "accuracy-run",
  "withdrawal",
  "staff-account",
  "staff-session",
  "rule-snapshot",
  "access-log",
  "other",
  // test-set-quality functional-spec section 10 and CN-TQ5 (change note CN-42).
  "export",
  "promotion",
  "consent",
  "residency-decision",
] as const;
/** An access-log target type. */
export type AccessLogTargetType = (typeof ACCESS_LOG_TARGET_TYPES)[number];
