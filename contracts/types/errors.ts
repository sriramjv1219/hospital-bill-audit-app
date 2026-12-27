/**
 * Results and error codes shared by every unit (C6; entities.md "Results and errors").
 *
 * Client-safe: type declarations only, no runtime code (NFR7.6).
 */

/**
 * The closed set of error codes any unit may return (BR1.2). A code outside this
 * union does not compile; new codes are added here and to the registry in
 * `contracts/server/errors/registry.ts` first.
 */
export type ErrorCode =
  | "SESSION_INVALID"
  | "GATE_NOT_PASSED"
  | "DECLARATION_INCOMPLETE"
  | "VALIDATION_FAILED"
  | "LIMIT_FILES"
  | "LIMIT_FILE_SIZE"
  | "LIMIT_PAGES"
  | "UPLOAD_OFFSET_MISMATCH"
  | "CHECKSUM_MISMATCH"
  | "PASSWORD_REQUIRED"
  | "PASSWORD_WRONG"
  | "JOB_RUNNING"
  | "NOT_FOUND"
  | "STORE_UNAVAILABLE"
  | "READ_FAILED"
  | "READ_TIMEOUT"
  | "READ_REJECTED"
  | "SERVICE_UNAVAILABLE"
  | "CANCELLED"
  | "STORE_FAILED"
  | "NOT_SIGNED_IN"
  | "ROLE_DENIED"
  | "MISSING_PROVENANCE"
  | "NOT_APPROVED"
  | "PROMOTION_REQUIRED"
  | "PROMOTION_GATE_FAILED"
  | "SCHEMA_VERSION_UNKNOWN"
  | "UNLISTED_FIELD"
  | "ORIGIN_REJECTED"
  | "STEP_UP_REQUIRED"
  | "LIBRARY_BUSY"
  | "RATE_LIMITED"
  | "NOT_IMPLEMENTED"
  | "INTERNAL"
  // test-set-quality (U10, Bolt 24; functional-spec.md section 9, change note CN-39).
  | "REAL_BILLS_NOT_ALLOWED"
  | "BETA_OFF"
  | "SAME_PERSON"
  | "LABELS_COMPLETE"
  | "LABELS_INCOMPLETE"
  | "ALREADY_RECONCILED"
  | "ALREADY_IN_FORCE"
  // test-set-quality (U10, Bolt 26; functional-spec.md section 9, CN-TQ2, CN-TQ6; change notes
  // CN-39 and CN-45).
  | "RUN_BILLS_INVALID"
  | "ALREADY_IMPORTED"
  | "SERVICE_NOT_APPROVED"
  | "LIBRARY_CHANGED"
  | "EXPORT_TOO_LARGE"
  // document-intake (U3, Bolt 27; functional-spec.md section 9, change note CN-DI2).
  | "BILL_STAGE_REQUIRED"
  | "UNSUPPORTED_FORMAT"
  | "ALREADY_UPLOADED"
  | "FILE_DAMAGED"
  | "PASSWORD_ATTEMPTS_USED"
  | "REPLACEMENT_NOT_ONE_PAGE"
  | "TIMED_OUT"
  // internal-ui (U11; functional-spec section 9, change note CN-IU3): server-side label drafts.
  | "DRAFT_STALE"
  | "DRAFT_TOO_LARGE"
  // session-privacy (U2; functional-spec section 12, change note CN-SP5): a consent, declaration or
  // beta answer after the answers were locked with the first file chunk.
  | "ANSWERS_LOCKED";

/** The codes a browser may receive from C1 or C2 (entities.md, `browserCode`). */
export type BrowserErrorCode =
  | "SESSION_INVALID"
  | "GATE_NOT_PASSED"
  | "VALIDATION_FAILED"
  | "LIMIT_FILES"
  | "LIMIT_FILE_SIZE"
  | "LIMIT_PAGES"
  | "UPLOAD_OFFSET_MISMATCH"
  | "CHECKSUM_MISMATCH"
  | "PASSWORD_REQUIRED"
  | "PASSWORD_WRONG"
  | "JOB_RUNNING"
  | "NOT_FOUND"
  | "STORE_UNAVAILABLE"
  | "NOT_SIGNED_IN"
  | "ROLE_DENIED"
  | "MISSING_PROVENANCE"
  | "NOT_APPROVED"
  | "PROMOTION_GATE_FAILED"
  | "SCHEMA_VERSION_UNKNOWN"
  | "UNLISTED_FIELD"
  | "ORIGIN_REJECTED"
  | "STEP_UP_REQUIRED"
  | "LIBRARY_BUSY"
  | "RATE_LIMITED"
  | "INTERNAL"
  // test-set-quality (U10, Bolt 24; change note CN-39).
  | "REAL_BILLS_NOT_ALLOWED"
  | "SAME_PERSON"
  | "LABELS_COMPLETE"
  | "LABELS_INCOMPLETE"
  | "ALREADY_RECONCILED"
  | "ALREADY_IN_FORCE"
  // test-set-quality (U10, Bolt 26; change notes CN-39 and CN-45).
  | "RUN_BILLS_INVALID"
  | "ALREADY_IMPORTED"
  | "SERVICE_NOT_APPROVED"
  | "LIBRARY_CHANGED"
  | "EXPORT_TOO_LARGE"
  // document-intake (U3, Bolt 27; functional-spec.md section 9, change note CN-DI2).
  | "BILL_STAGE_REQUIRED"
  | "UNSUPPORTED_FORMAT"
  | "ALREADY_UPLOADED"
  | "FILE_DAMAGED"
  | "PASSWORD_ATTEMPTS_USED"
  | "REPLACEMENT_NOT_ONE_PAGE"
  | "TIMED_OUT"
  // internal-ui (U11; functional-spec section 9, change note CN-IU3): server-side label drafts.
  | "DRAFT_STALE"
  | "DRAFT_TOO_LARGE"
  // session-privacy (U2; change note CN-SP5).
  | "ANSWERS_LOCKED";

/** A text-catalogue key for an error message: `error.<code in lower kebab case>` (BR1.6, NFR13.1). */
export type ErrorMessageKey = `error.${string}`;

/**
 * A named failure. `reason` is developer-facing, at most 200 characters, never carries
 * bill content, and goes to logs only (BR1.4, BR1.6). `limit` is set only for `LIMIT_*`.
 * `attemptsLeft` is set only for `PASSWORD_WRONG` and `fileId` only for `ALREADY_UPLOADED`
 * (document-intake, CN-DI2).
 */
export interface ErrorInfo {
  readonly code: ErrorCode;
  readonly reason: string;
  readonly limit?: number;
  readonly attemptsLeft?: number;
  readonly fileId?: string;
}

/** The success variant of a {@link Result}; `value` is `undefined` for operations returning nothing. */
export interface Success<T> {
  readonly ok: true;
  readonly value: T;
}

/** The failure variant of a {@link Result}. */
export interface Failure {
  readonly ok: false;
  readonly error: ErrorInfo;
}

/** What every unit operation returns; nothing throws across a unit boundary (BR1.1, D-CD5). */
export type Result<T> = Success<T> | Failure;
