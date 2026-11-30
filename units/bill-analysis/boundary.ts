import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { fail, internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import { parseInput } from "@/contracts/server/schemas/parse";

/**
 * The boundary of every bill-analysis operation (security-design.md section 4; contracts BR1.1,
 * BR1.5; NFR7.4): checks the input against its strict schema (`VALIDATION_FAILED`), runs the
 * body, and turns any unexpected fault into `INTERNAL`, logged without its message. Named
 * failures are logged by code only; nothing from a bill reaches a log or a reason.
 */
export async function operation<S extends z.ZodType, T>(
  schema: S,
  raw: unknown,
  body: (input: z.output<S>) => Promise<Result<T>>,
): Promise<Result<T>> {
  const input = parseInput(schema, raw);
  if (!input.ok) {
    log("unit.failure", { code: input.error.code });
    return input;
  }
  try {
    const result = await body(input.value);
    if (!result.ok) log("unit.failure", { code: result.error.code });
    return result;
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}

/** What an operation of a later build group returns until that group is built (plan Step 9). */
export function notBuiltYet(): Result<never> {
  return fail("NOT_IMPLEMENTED", "built in a later group of bill-analysis");
}
