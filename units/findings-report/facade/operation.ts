import "@/units/findings-report/boundary";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import { parseInput } from "@/contracts/server/schemas/parse";

/*
 * The boundary of every C11 operation (contracts BR1.1, BR1.5; NFR7.1, NFR7.2): the input is
 * checked against its strict schema first (`VALIDATION_FAILED`, with a fixed reason and no value),
 * the body runs, and any unexpected fault becomes `INTERNAL`, logged without its message. Nothing
 * throws across the boundary.
 */

/** Parses `raw` with `schema`, runs `body` and returns its `Result`. */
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
    return await body(input.value);
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}
