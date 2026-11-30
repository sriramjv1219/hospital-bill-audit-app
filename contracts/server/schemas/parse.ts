import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/**
 * Checks `raw` against `schema` at a boundary (NFR7.1). Any failure is `VALIDATION_FAILED`
 * with a fixed reason: no detail of which value failed is passed on (NFR7.5, BR1.4).
 */
export function parseInput<S extends z.ZodType>(schema: S, raw: unknown): Result<z.output<S>> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return fail("VALIDATION_FAILED", "input did not match its schema");
  return ok(parsed.data);
}
