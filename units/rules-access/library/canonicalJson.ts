import "server-only";
import { createHash } from "node:crypto";

/** Rewrites a value with object keys sorted at every depth; arrays keep their order (TS-4, BR5.9). */
function normalise(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalise);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const inner = (value as Record<string, unknown>)[key];
      if (inner !== undefined) out[key] = normalise(inner);
    }
    return out;
  }
  return value;
}

/**
 * The fixed serialisation of a snapshot or file body: JSON with object keys sorted, arrays in the
 * order they were given (the builder gives them in key order), and no undefined values. The same
 * input always gives the same bytes (BR5.3, BR5.9, NFR6.1).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalise(value));
}

/** SHA-256 of a string, lower-case hex (BR5.9, reliability design 2). */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
