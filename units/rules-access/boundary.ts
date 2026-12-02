import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import { parseInput } from "@/contracts/server/schemas/parse";

/**
 * The boundary of every rules-access operation (security-design.md section 4; contracts BR1.1,
 * BR1.5; NFR7.7): checks the input against its strict schema (`VALIDATION_FAILED`), runs the
 * body, and turns any unexpected fault into `INTERNAL`, logged without its message. Named
 * failures are logged by code only; no item value, token or name reaches a log or a reason.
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
  return guarded(() => body(input.value));
}

/** Runs `body` with the same fault handling as {@link operation}, for operations with no schema input. */
export async function guarded<T>(body: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    const result = await body();
    if (!result.ok) log("unit.failure", { code: result.error.code });
    return result;
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}
