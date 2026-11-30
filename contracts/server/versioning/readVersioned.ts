import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { AccuracyRunResult, RuleSnapshot } from "@/contracts/server/schemas/shapes";

/**
 * The schema versions each reader knows, per stored or file shape (BR4.1). A writer never
 * reuses a version number for a different shape (BR4.3); a changed shape adds a number.
 * The consented record's schema is owned by feedback-insights (U7); its known versions are
 * fixed here so every reader refuses the same unknown versions.
 */
export const KNOWN_VERSIONS = {
  "consented-record": [1],
  "rule-snapshot": [1],
  "accuracy-run-result": [1],
} as const satisfies Record<string, readonly number[]>;

/** A shape that carries `schemaVersion` (BR4.1). */
export type VersionedShapeName = keyof typeof KNOWN_VERSIONS;

/** The shapes this unit can read in full, each with its schema. */
const READABLE_SHAPES = {
  "rule-snapshot": { schema: RuleSnapshot, unknownFieldCode: "VALIDATION_FAILED" },
  "accuracy-run-result": { schema: AccuracyRunResult, unknownFieldCode: "UNLISTED_FIELD" },
} as const;

/** A shape this unit can read in full with the version-first reader (BR4.1, BR4.2). */
export type ReadableShapeName = keyof typeof READABLE_SHAPES;

/**
 * Reads only `schemaVersion` and checks it against the reader's known versions. Nothing
 * else is read when it is unknown: `SCHEMA_VERSION_UNKNOWN` (BR4.1).
 */
export function checkSchemaVersion(shape: VersionedShapeName, raw: unknown): Result<number> {
  const version =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  const known: readonly number[] = KNOWN_VERSIONS[shape];
  if (typeof version !== "number" || !known.includes(version)) {
    return fail("SCHEMA_VERSION_UNKNOWN", "schema version not known to this reader");
  }
  return ok(version);
}

/**
 * The version-first reader (functional-spec.md section 5): version first, then every field
 * at every depth. For the accuracy result file an unlisted field anywhere is
 * `UNLISTED_FIELD` and nothing is imported (BR4.2); any other mismatch is
 * `VALIDATION_FAILED`.
 */
export function readVersioned<N extends ReadableShapeName>(
  shape: N,
  raw: unknown,
): Result<z.output<(typeof READABLE_SHAPES)[N]["schema"]>> {
  const version = checkSchemaVersion(shape, raw);
  if (!version.ok) return version;
  const { schema, unknownFieldCode } = READABLE_SHAPES[shape];
  const parsed = schema.safeParse(raw);
  if (parsed.success) return ok(parsed.data as z.output<(typeof READABLE_SHAPES)[N]["schema"]>);
  const hasUnlisted = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
  if (hasUnlisted && unknownFieldCode === "UNLISTED_FIELD") {
    return fail("UNLISTED_FIELD", "file holds a field the schema does not list");
  }
  return fail("VALIDATION_FAILED", "file did not match its schema");
}
