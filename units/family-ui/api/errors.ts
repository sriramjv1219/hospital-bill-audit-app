// The family-ui error type and its catalogue text (NFR7.7; BR9.1; security design section 15).
// A FamilyError carries a code only: never an answer body, a value, a file name or bill text, so
// React's own report of a caught error prints nothing of the bill.
import type { ErrorCode } from "@/contracts/types/errors";
import { errorKey, hasText, type TextKey } from "@/text/catalogue";

/** The codes the browser adds to the C1 codes: no answer, no answer in time, a refused answer shape. */
export const LOCAL_ERROR_CODES = ["NETWORK", "TIMEOUT", "GUARD"] as const;
/** One of the browser's own codes. */
export type LocalErrorCode = (typeof LOCAL_ERROR_CODES)[number];
/** A code a family call can fail with: a C1 code or a browser code. */
export type FamilyErrorCode = LocalErrorCode | ErrorCode;

/** A failed family call, carrying its code and, for a C1 answer, the HTTP status. */
export class FamilyError extends Error {
  readonly code: FamilyErrorCode;
  readonly status?: number;

  constructor(code: FamilyErrorCode, status?: number) {
    super(code);
    this.name = "FamilyError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/** True for a FamilyError (any other thrown value is treated as `INTERNAL` by the screens). */
export function isFamilyError(value: unknown): value is FamilyError {
  return value instanceof FamilyError;
}

/** The generic text for a browser code: the work is kept and the family can try again. */
const LOCAL_TEXT: Readonly<Record<LocalErrorCode, TextKey>> = {
  NETWORK: "family.common.something-wrong",
  TIMEOUT: "family.common.something-wrong",
  GUARD: "family.common.something-wrong",
};

/**
 * The catalogue key for a code (BR9.1): the browser codes have the generic text; a C1 code has
 * `error.<code>`; a code with no text has the `INTERNAL` text. Never the server's message.
 */
export function errorTextKey(code: string): TextKey {
  if ((LOCAL_ERROR_CODES as readonly string[]).includes(code)) {
    return LOCAL_TEXT[code as LocalErrorCode];
  }
  const key = errorKey(code);
  return hasText(key) ? key : "error.internal";
}

/** The code of a C1 error body (`{ code, message }`), or `undefined` when it is not one. */
export function errorCodeOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const code = (body as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined;
}
