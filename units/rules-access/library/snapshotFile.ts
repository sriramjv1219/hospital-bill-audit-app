import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { RuleSnapshot as RuleSnapshotSchema } from "@/contracts/server/schemas/shapes";
import { CatalogueContent, ReferenceItems } from "@/contracts/server/schemas/snapshotContent";
import { canonicalJson, sha256Hex } from "@/units/rules-access/library/canonicalJson";

/** The schema versions of the snapshot file this reader knows (BR5.9; D-CD4). */
export const SNAPSHOT_FILE_VERSIONS: readonly number[] = [1];

/** The most bytes a snapshot file may have: the 100,000-entry limit plus room (NFR14.2). */
export const MAX_SNAPSHOT_FILE_BYTES = 400_000_000;

/** The file for the offline runner: schema version, checksum of the body, and the snapshot (BR5.9). */
const SnapshotFile = z.strictObject({
  schemaVersion: z.literal(1),
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
  snapshot: RuleSnapshotSchema,
});

/** Writes the snapshot file: sorted keys, the SHA-256 of the snapshot body, no bill or staff data (BR5.9). */
export function encodeSnapshotFile(snapshot: RuleSnapshot): Uint8Array {
  const body = canonicalJson(snapshot);
  const file = `{"checksum":"${sha256Hex(body)}","schemaVersion":1,"snapshot":${body}}`;
  return new TextEncoder().encode(file);
}

/**
 * Reads a snapshot file (BR5.9): an unknown `schemaVersion` is `SCHEMA_VERSION_UNKNOWN` (read
 * first, nothing else is looked at), a field the shapes do not list at any depth is
 * `UNLISTED_FIELD`, a checksum that does not match the body is `VALIDATION_FAILED`. The checksum
 * detects accidental damage only.
 */
export function decodeSnapshotFile(bytes: Uint8Array): Result<RuleSnapshot> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SNAPSHOT_FILE_BYTES)
    return fail("VALIDATION_FAILED", "the snapshot file is empty or too large");
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("VALIDATION_FAILED", "the snapshot file is not readable JSON");
  }
  const version =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  if (typeof version !== "number" || !SNAPSHOT_FILE_VERSIONS.includes(version))
    return fail("SCHEMA_VERSION_UNKNOWN", "snapshot file version not known to this reader");
  const parsed = SnapshotFile.safeParse(raw);
  if (!parsed.success) {
    const unlisted = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
    return unlisted
      ? fail("UNLISTED_FIELD", "the snapshot file holds a field the shapes do not list")
      : fail("VALIDATION_FAILED", "the snapshot file did not match its shape");
  }
  const { snapshot, checksum } = parsed.data;
  // The catalogue and reference lists are free-form maps in C6; the shared shapes list their fields.
  for (const [part, schema] of [
    [snapshot.catalogue, CatalogueContent],
    [snapshot.referenceItems, ReferenceItems],
  ] as const) {
    if (Object.keys(part).length === 0) continue;
    const inner = schema.safeParse(part);
    if (!inner.success) {
      const unlisted = inner.error.issues.some((issue) => issue.code === "unrecognized_keys");
      return unlisted
        ? fail("UNLISTED_FIELD", "the snapshot file holds a field the shapes do not list")
        : fail("VALIDATION_FAILED", "the snapshot content did not match its shape");
    }
  }
  if (sha256Hex(canonicalJson(snapshot)) !== checksum)
    return fail("VALIDATION_FAILED", "the snapshot file checksum does not match (damaged file)");
  return ok(snapshot);
}
