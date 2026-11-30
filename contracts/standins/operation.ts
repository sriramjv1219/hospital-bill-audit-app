import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import { parseInput } from "@/contracts/server/schemas/parse";

/**
 * The boundary of every stand-in operation (BR1.1, BR1.5; NFR7.1): checks the input
 * against its schema (`VALIDATION_FAILED` on any mismatch), runs the body, and turns any
 * unexpected fault into `INTERNAL`, logged without its message. Named failures are
 * logged by code only.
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

/** Deep-freezes a value so a pinned shape can never change at runtime (BR8.2). */
export function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** The current time as an Instant (UTC, BR2.6). */
export function nowInstant(): string {
  return new Date().toISOString();
}
