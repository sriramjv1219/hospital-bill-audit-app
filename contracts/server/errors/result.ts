import "server-only";
import type { ErrorCode, Failure, Result, Success } from "@/contracts/types/errors";

/** The longest reason a Failure may carry (BR1.4). */
export const MAX_REASON_LENGTH = 200;

/** A Success carrying `value` (BR1.1). */
export function ok<T>(value: T): Success<T> {
  return { ok: true, value };
}

/** A Success for an operation that returns nothing. */
export function okVoid(): Success<void> {
  return { ok: true, value: undefined };
}

/**
 * A Failure with a registry code (BR1.2). The reason is developer-facing and is cut to 200
 * characters (BR1.4); callers pass fixed strings, never input values. `limit` is kept only
 * for `LIMIT_*` codes (NFR7.5).
 */
export function fail(code: ErrorCode, reason: string, limit?: number): Failure {
  const trimmed = reason.trim();
  const safeReason = (trimmed.length > 0 ? trimmed : "failed").slice(0, MAX_REASON_LENGTH);
  if (limit !== undefined && code.startsWith("LIMIT_")) {
    return { ok: false, error: { code, reason: safeReason, limit } };
  }
  return { ok: false, error: { code, reason: safeReason } };
}

/** A `PASSWORD_WRONG` Failure carrying how many attempts are left (BR5.2, CN-DI2). */
export function failPasswordWrong(reason: string, attemptsLeft: number): Failure {
  const base = fail("PASSWORD_WRONG", reason);
  return {
    ok: false,
    error: { ...base.error, attemptsLeft: Math.max(0, Math.trunc(attemptsLeft)) },
  };
}

/** An `ALREADY_UPLOADED` Failure carrying the file already received (BR3.1, CN-DI2). */
export function failAlreadyUploaded(reason: string, fileId: string): Failure {
  const base = fail("ALREADY_UPLOADED", reason);
  return { ok: false, error: { ...base.error, fileId } };
}

/** The Failure for an unexpected fault: `INTERNAL` with a generic reason (BR1.5). */
export function internal(reason = "unexpected fault"): Failure {
  return fail("INTERNAL", reason);
}

/** The Failure every stand-in operation outside the skeleton returns (BR10.1). */
export function notImplemented(): Failure {
  return fail("NOT_IMPLEMENTED", "stand-in");
}

/** True for a Success; narrows the Result. */
export function isOk<T>(result: Result<T>): result is Success<T> {
  return result.ok;
}
