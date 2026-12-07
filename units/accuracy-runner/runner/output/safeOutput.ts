import { isReasonCode, type ReasonCode } from "@/units/accuracy-runner/shared/reasons";

/*
 * Safe output (security-design.md section 8; NFR8.1). Whatever was thrown or returned by a reader,
 * a check or a schema is reduced to a reason code before anything is printed or logged, so page
 * text, line text, amounts and label values can never get through. An uncaught error is only ever
 * `internal-error`: its message and stack trace are dropped.
 */

/** A runner failure that carries only a reason code and, for schema errors, a field path. */
export class RunFailure extends Error {
  constructor(
    readonly reason: ReasonCode,
    readonly fieldPath?: string,
  ) {
    super(reason);
    this.name = "RunFailure";
  }
}

/** The reason code for anything thrown: a `RunFailure`'s own code, otherwise `internal-error`. */
export function reasonForThrown(thrown: unknown): ReasonCode {
  if (thrown instanceof RunFailure && isReasonCode(thrown.reason)) return thrown.reason;
  return "internal-error";
}

/** The failing field path of a thrown `RunFailure`, if it has one; nothing else is kept. */
export function pathForThrown(thrown: unknown): string | undefined {
  return thrown instanceof RunFailure ? thrown.fieldPath : undefined;
}
