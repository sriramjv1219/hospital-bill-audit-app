import "server-only";
import type { BrowserErrorCode, ErrorCode, ErrorMessageKey } from "@/contracts/types/errors";

/** HTTP status by point in the flow; `default` when there is one status (entities.md). */
export type HttpStatusByPoint =
  { readonly default: number } | { readonly announce: number; readonly complete: number };

/** One entry of the error code registry (entities.md, ErrorCodeDefinition). */
export interface ErrorCodeDefinition {
  readonly raisedBy: readonly string[];
  /** The code sent to a browser; absent when the code never reaches one (BR1.7). */
  readonly browserCode?: BrowserErrorCode;
  readonly httpStatus?: HttpStatusByPoint;
  /** What the server does instead of answering with an error, for codes with no browser code. */
  readonly handling?: string;
}

/**
 * The closed error code registry: 55 codes, how each reaches a browser, and the handling
 * entry for those that never do (BR1.2, BR1.6, BR1.7; Contract Design error code mapping
 * plus `NOT_IMPLEMENTED`, CN-5). `satisfies` keeps it exactly in step with {@link ErrorCode}.
 */
export const ERROR_REGISTRY = {
  SESSION_INVALID: {
    raisedBy: ["C7", "every owner"],
    browserCode: "SESSION_INVALID",
    httpStatus: { default: 401 },
  },
  GATE_NOT_PASSED: {
    raisedBy: ["C7"],
    browserCode: "GATE_NOT_PASSED",
    httpStatus: { default: 403 },
  },
  DECLARATION_INCOMPLETE: {
    raisedBy: ["C7"],
    browserCode: "VALIDATION_FAILED",
    httpStatus: { default: 422 },
  },
  VALIDATION_FAILED: {
    raisedBy: ["any"],
    browserCode: "VALIDATION_FAILED",
    httpStatus: { default: 422 },
  },
  LIMIT_FILES: { raisedBy: ["C8"], browserCode: "LIMIT_FILES", httpStatus: { default: 409 } },
  LIMIT_FILE_SIZE: {
    raisedBy: ["C8"],
    browserCode: "LIMIT_FILE_SIZE",
    httpStatus: { default: 409 },
  },
  LIMIT_PAGES: {
    raisedBy: ["C8"],
    browserCode: "LIMIT_PAGES",
    httpStatus: { announce: 409, complete: 422 },
  },
  UPLOAD_OFFSET_MISMATCH: {
    raisedBy: ["C8"],
    browserCode: "UPLOAD_OFFSET_MISMATCH",
    httpStatus: { default: 409 },
  },
  CHECKSUM_MISMATCH: {
    raisedBy: ["C8"],
    browserCode: "CHECKSUM_MISMATCH",
    httpStatus: { default: 422 },
  },
  PASSWORD_REQUIRED: {
    raisedBy: ["C8"],
    browserCode: "PASSWORD_REQUIRED",
    httpStatus: { default: 422 },
  },
  PASSWORD_WRONG: { raisedBy: ["C8"], browserCode: "PASSWORD_WRONG", httpStatus: { default: 422 } },
  JOB_RUNNING: { raisedBy: ["C9"], browserCode: "JOB_RUNNING", httpStatus: { default: 409 } },
  NOT_FOUND: { raisedBy: ["any"], browserCode: "NOT_FOUND", httpStatus: { default: 404 } },
  STORE_UNAVAILABLE: {
    raisedBy: ["any"],
    browserCode: "STORE_UNAVAILABLE",
    httpStatus: { default: 503 },
  },
  READ_FAILED: {
    raisedBy: ["C3", "C10"],
    handling: "the page shows as failed in progress; checks needing it show as could not run",
  },
  READ_TIMEOUT: { raisedBy: ["C3"], handling: "as READ_FAILED" },
  READ_REJECTED: { raisedBy: ["C3"], handling: "as READ_FAILED" },
  SERVICE_UNAVAILABLE: {
    raisedBy: ["C3"],
    handling: "retried per the time-limit table, then as READ_FAILED",
  },
  CANCELLED: {
    raisedBy: ["C9"],
    handling: "the session has ended; the next request gets SESSION_INVALID",
  },
  STORE_FAILED: {
    raisedBy: ["C12"],
    handling: "the consented record is dropped and an alert raised",
  },
  NOT_SIGNED_IN: { raisedBy: ["C13"], browserCode: "NOT_SIGNED_IN", httpStatus: { default: 401 } },
  ROLE_DENIED: { raisedBy: ["C13"], browserCode: "ROLE_DENIED", httpStatus: { default: 403 } },
  MISSING_PROVENANCE: {
    raisedBy: ["C13"],
    browserCode: "MISSING_PROVENANCE",
    httpStatus: { default: 422 },
  },
  NOT_APPROVED: { raisedBy: ["C13"], browserCode: "NOT_APPROVED", httpStatus: { default: 409 } },
  PROMOTION_REQUIRED: {
    raisedBy: ["C13"],
    browserCode: "PROMOTION_GATE_FAILED",
    httpStatus: { default: 422 },
  },
  PROMOTION_GATE_FAILED: {
    raisedBy: ["C14"],
    browserCode: "PROMOTION_GATE_FAILED",
    httpStatus: { default: 422 },
  },
  SCHEMA_VERSION_UNKNOWN: {
    raisedBy: ["C13", "C14"],
    browserCode: "SCHEMA_VERSION_UNKNOWN",
    httpStatus: { default: 422 },
  },
  UNLISTED_FIELD: {
    raisedBy: ["C14"],
    browserCode: "UNLISTED_FIELD",
    httpStatus: { default: 422 },
  },
  ORIGIN_REJECTED: {
    raisedBy: ["route layer"],
    browserCode: "ORIGIN_REJECTED",
    httpStatus: { default: 403 },
  },
  // Added by change note CN-13 with rules-access (U9): the staff must sign in again for this action,
  // and the library is being changed by someone else, so try again.
  STEP_UP_REQUIRED: {
    raisedBy: ["C13"],
    browserCode: "STEP_UP_REQUIRED",
    httpStatus: { default: 401 },
  },
  LIBRARY_BUSY: { raisedBy: ["C13"], browserCode: "LIBRARY_BUSY", httpStatus: { default: 409 } },
  // Added by change note CN-15 with rules-access (U9, Bolt 12): too many requests from one client
  // address on the sign-in routes or from one staff session on the internal API (NFR7.11).
  RATE_LIMITED: {
    raisedBy: ["route layer"],
    browserCode: "RATE_LIMITED",
    httpStatus: { default: 429 },
  },
  NOT_IMPLEMENTED: {
    raisedBy: ["stand-ins only"],
    browserCode: "INTERNAL",
    httpStatus: { default: 500 },
    handling: "never returned by a real unit (BR10.6)",
  },
  INTERNAL: { raisedBy: ["any"], browserCode: "INTERNAL", httpStatus: { default: 500 } },
  // Added by change note CN-39 with test-set-quality (U10, Bolt 24; functional-spec.md section 9).
  REAL_BILLS_NOT_ALLOWED: {
    raisedBy: ["C14", "C6"],
    browserCode: "REAL_BILLS_NOT_ALLOWED",
    httpStatus: { default: 409 },
  },
  BETA_OFF: {
    raisedBy: ["C6"],
    handling: "the sink has no route; document-intake deletes the original and raises an alert",
  },
  SAME_PERSON: { raisedBy: ["C14"], browserCode: "SAME_PERSON", httpStatus: { default: 409 } },
  LABELS_COMPLETE: {
    raisedBy: ["C14"],
    browserCode: "LABELS_COMPLETE",
    httpStatus: { default: 409 },
  },
  LABELS_INCOMPLETE: {
    raisedBy: ["C14"],
    browserCode: "LABELS_INCOMPLETE",
    httpStatus: { default: 409 },
  },
  ALREADY_RECONCILED: {
    raisedBy: ["C14"],
    browserCode: "ALREADY_RECONCILED",
    httpStatus: { default: 409 },
  },
  ALREADY_IN_FORCE: {
    raisedBy: ["C14"],
    browserCode: "ALREADY_IN_FORCE",
    httpStatus: { default: 409 },
  },
  // Added by change notes CN-39 and CN-45 with test-set-quality (U10, Bolt 26; functional-spec.md
  // section 9; CN-TQ2, CN-TQ6).
  RUN_BILLS_INVALID: {
    raisedBy: ["C14"],
    browserCode: "RUN_BILLS_INVALID",
    httpStatus: { default: 422 },
  },
  ALREADY_IMPORTED: {
    raisedBy: ["C14"],
    browserCode: "ALREADY_IMPORTED",
    httpStatus: { default: 409 },
  },
  SERVICE_NOT_APPROVED: {
    raisedBy: ["C14"],
    browserCode: "SERVICE_NOT_APPROVED",
    httpStatus: { default: 422 },
  },
  LIBRARY_CHANGED: {
    raisedBy: ["C13"],
    browserCode: "LIBRARY_CHANGED",
    httpStatus: { default: 409 },
  },
  EXPORT_TOO_LARGE: {
    raisedBy: ["C14"],
    browserCode: "EXPORT_TOO_LARGE",
    httpStatus: { default: 422 },
  },
  // Added by change note CN-DI2 with document-intake (U3, Bolt 27; functional-spec.md section 9).
  // TIMED_OUT has no status in the design; it is a refusal of the file, so 422 like FILE_DAMAGED.
  BILL_STAGE_REQUIRED: {
    raisedBy: ["C8"],
    browserCode: "BILL_STAGE_REQUIRED",
    httpStatus: { default: 409 },
  },
  UNSUPPORTED_FORMAT: {
    raisedBy: ["C8"],
    browserCode: "UNSUPPORTED_FORMAT",
    httpStatus: { default: 415 },
  },
  ALREADY_UPLOADED: {
    raisedBy: ["C8"],
    browserCode: "ALREADY_UPLOADED",
    httpStatus: { default: 409 },
  },
  FILE_DAMAGED: { raisedBy: ["C8"], browserCode: "FILE_DAMAGED", httpStatus: { default: 422 } },
  PASSWORD_ATTEMPTS_USED: {
    raisedBy: ["C8"],
    browserCode: "PASSWORD_ATTEMPTS_USED",
    httpStatus: { default: 422 },
  },
  REPLACEMENT_NOT_ONE_PAGE: {
    raisedBy: ["C8"],
    browserCode: "REPLACEMENT_NOT_ONE_PAGE",
    httpStatus: { default: 422 },
  },
  TIMED_OUT: { raisedBy: ["C8"], browserCode: "TIMED_OUT", httpStatus: { default: 422 } },
  // internal-ui (U11; change note CN-IU3): a label draft saved over a newer one, or over 2 MiB.
  DRAFT_STALE: { raisedBy: ["C14"], browserCode: "DRAFT_STALE", httpStatus: { default: 409 } },
  DRAFT_TOO_LARGE: {
    raisedBy: ["C14"],
    browserCode: "DRAFT_TOO_LARGE",
    httpStatus: { default: 413 },
  },
  // session-privacy (U2; change note CN-SP5): the answers were locked with the first file chunk, so
  // consent, declarations and the beta answer can no longer change; Discard is the way to withdraw.
  ANSWERS_LOCKED: { raisedBy: ["C7"], browserCode: "ANSWERS_LOCKED", httpStatus: { default: 409 } },
} as const satisfies Record<ErrorCode, ErrorCodeDefinition>;

/** Every registry code, in registry order. */
export const ERROR_CODES = Object.keys(ERROR_REGISTRY) as ErrorCode[];

const ERROR_CODE_SET: ReadonlySet<string> = new Set(ERROR_CODES);

/** True when `value` is a code in the registry (BR1.2). */
export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && ERROR_CODE_SET.has(value);
}

/** The text-catalogue key for a code: `error.<code in lower kebab case>` (BR1.6, NFR13.1). */
export function messageKeyFor(code: ErrorCode): ErrorMessageKey {
  return `error.${code.toLowerCase().replace(/_/g, "-")}`;
}

/**
 * The definition used for a code reaching the route layer. A code the registry does not
 * know is treated as `INTERNAL` (BR1.3).
 */
export function definitionFor(code: unknown): { code: ErrorCode; definition: ErrorCodeDefinition } {
  if (isErrorCode(code)) return { code, definition: ERROR_REGISTRY[code] };
  return { code: "INTERNAL", definition: ERROR_REGISTRY.INTERNAL };
}

/** The point in the flow at which a status is chosen; only `LIMIT_PAGES` has two. */
export type FlowPoint = "default" | "announce" | "complete";

/**
 * The HTTP status for a definition at a point in the flow, or `undefined` when the code
 * never reaches a browser. A two-status code falls back to its first point.
 */
export function httpStatusFor(
  definition: ErrorCodeDefinition,
  point: FlowPoint = "default",
): number | undefined {
  const status = definition.httpStatus;
  if (!status) return undefined;
  if ("default" in status) return status.default;
  return point === "complete" ? status.complete : status.announce;
}
