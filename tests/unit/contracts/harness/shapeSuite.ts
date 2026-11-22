// The reusable shape suite (BR10.1): runs against every operation of a unit, stand-in or
// real. Every operation must return a Result of the declared shape, use only registry
// codes, and never throw, whatever it is given. Kept for the real units, which replace
// the stand-ins without changing these tests.
import { isErrorCode } from "@/contracts/server/errors/registry";
import { MAX_REASON_LENGTH } from "@/contracts/server/errors/result";

/** The names of an object's methods. */
export type MethodNames<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T] &
  string;

/** One operation of a unit, as the suite calls it. */
export interface OperationSpec {
  readonly name: string;
  readonly call: (input: unknown) => Promise<unknown>;
  /** True when the stand-in returns `NOT_IMPLEMENTED` for this operation. */
  readonly notImplemented?: boolean;
}

/** Inputs no operation should accept or throw on. */
export const GARBAGE_INPUTS: readonly unknown[] = [
  undefined,
  null,
  42,
  "not-an-id",
  [],
  {},
  { sessionId: "ses_short" },
  { sessionId: 7, extra: { nested: true } },
];

/** Checks that `value` is a Result of the declared shape; returns a reason when it is not. */
export function resultShapeProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return "not an object";
  const result = value as { ok?: unknown; value?: unknown; error?: unknown };
  if (result.ok === true) return "value" in result ? undefined : "success without a value key";
  if (result.ok !== false) return "ok is not a boolean";
  const error = result.error as { code?: unknown; reason?: unknown; limit?: unknown } | undefined;
  if (!error || typeof error !== "object") return "failure without an error";
  if (!isErrorCode(error.code)) return `code outside the registry: ${String(error.code)}`;
  if (typeof error.reason !== "string" || error.reason.length === 0) return "reason missing";
  if (error.reason.length > MAX_REASON_LENGTH) return "reason over 200 characters";
  const keys = Object.keys(error).sort().join(",");
  const allowed = String(error.code).startsWith("LIMIT_")
    ? ["code,limit,reason", "code,reason"]
    : ["code,reason"];
  if (!allowed.includes(keys)) return `unexpected error fields: ${keys}`;
  return undefined;
}

/** Defines the shape tests for one unit's operations. */
export function shapeSuite(unitName: string, operations: () => readonly OperationSpec[]): void {
  describe(`shape suite: ${unitName}`, () => {
    for (const spec of operations()) {
      it(`${spec.name} returns a well-formed Result for every garbage input and never throws`, async () => {
        for (const input of GARBAGE_INPUTS) {
          const result = await spec.call(input);
          expect(resultShapeProblem(result)).toBeUndefined();
        }
      });

      if (spec.notImplemented) {
        it(`${spec.name} returns exactly NOT_IMPLEMENTED (stand-in)`, async () => {
          for (const input of GARBAGE_INPUTS) {
            expect(await spec.call(input)).toEqual({
              ok: false,
              error: { code: "NOT_IMPLEMENTED", reason: "stand-in" },
            });
          }
        });
      }
    }
  });
}
