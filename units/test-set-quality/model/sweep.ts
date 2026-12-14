import "server-only";
import type { TestBillState } from "@/contracts/server/vocabulary/testSet";
import { parseTestSetKey } from "@/units/test-set-quality/files/keys";
import {
  CLOSED_EXPORT_STATES,
  type BillFileRecord,
  type ExportArchiveRecord,
  type UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";

/*
 * The sweep rules (security-design sections 6 and 7; reliability-design sections 4 and 7;
 * code-generation Step 27). Pure functions over the facts the hourly sweep reads: when a record
 * has run out its time, and when a stored object has no record left and may go. An object younger
 * than the 1-hour grace is never removed, because a render (20 s a page), an upload completion
 * (5 s) or a sink call (30 s) may still be writing it, and the current generation of a `building`
 * archive is never removed at all.
 */

/** No stored object younger than this is removed by the sweep (security-design section 7). */
export const ORPHAN_GRACE_MS = 60 * 60 * 1000;
/** How long a beta original waits for redaction (BR2.6). */
export const QUARANTINE_MS = 7 * 24 * 60 * 60 * 1000;
/** The beta sink's retry window (reliability-design section 6). */
export const HANDOVER_WINDOW_MS = 10 * 60 * 1000;
/** How long a closed upload session row is kept (security-design section 1, job role). */
export const UPLOAD_ROW_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a closed export archive row is kept (security-design section 1, job role). */
export const ARCHIVE_ROW_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** A render claim not refreshed for this long belongs to a dead task (security-design section 5). */
export const RENDER_CLAIM_MS = 10 * 60 * 1000;
/** After this many claims an original is not claimed again (infrastructure R-12). */
export const MAX_RENDER_ATTEMPTS = 3;

/** One stored object as the sweep lists it. */
export interface StoredObject {
  readonly key: string;
  /** When the object was last written, in milliseconds since the epoch. */
  readonly lastModified: number;
}

/** What the store holds for the keys of one listing. */
export interface SweepFacts {
  /** The state of each bill that still has a row. */
  readonly bills: ReadonlyMap<string, TestBillState>;
  /** Every file row of those bills. */
  readonly files: readonly Pick<
    BillFileRecord,
    "testBillId" | "kind" | "pageNumber" | "fileFormat"
  >[];
  /** The state of each upload session that still has a row. */
  readonly uploads: ReadonlyMap<string, UploadSessionRecord["state"]>;
  /** Each export archive that still has a row. */
  readonly archives: ReadonlyMap<
    string,
    Pick<ExportArchiveRecord, "state" | "generation" | "readyGeneration">
  >;
}

/** What the sweep does with one object. */
export type OrphanDecision = "delete" | "keep" | "too-young";

function hasRow(
  facts: SweepFacts,
  testBillId: string,
  kind: BillFileRecord["kind"],
  page?: number,
  format?: BillFileRecord["fileFormat"],
) {
  return facts.files.some(
    (f) =>
      f.testBillId === testBillId &&
      f.kind === kind &&
      (page === undefined || f.pageNumber === page) &&
      (format === undefined || f.fileFormat === format),
  );
}

/** Whether an export object's record lets it stay (security-design section 6). */
function exportKept(
  archive: Pick<ExportArchiveRecord, "state" | "generation" | "readyGeneration"> | undefined,
  generation: number,
): boolean {
  if (!archive || CLOSED_EXPORT_STATES.includes(archive.state)) return false;
  if (archive.state === "ready") return generation === archive.readyGeneration;
  return generation >= archive.generation; // building: never the current generation
}

/** Whether the object's record is missing or closed, by the table of security-design section 7. */
function recordGone(key: string, facts: SweepFacts): boolean | undefined {
  const parsed = parseTestSetKey(key);
  if (!parsed) return undefined;
  switch (parsed.kind) {
    case "bill-page": {
      const state = facts.bills.get(parsed.testBillId);
      if (state === undefined || state === "withdrawn") return true;
      return !hasRow(facts, parsed.testBillId, "redacted", parsed.page, parsed.format);
    }
    case "bill-render":
      return !hasRow(facts, parsed.testBillId, "redacted", parsed.page);
    case "quarantine-original":
    case "quarantine-render":
      return !hasRow(facts, parsed.testBillId, "quarantined-original");
    case "quarantine-tmp":
      return true;
    case "upload-chunk":
      return facts.uploads.get(parsed.uploadId) !== "open";
    case "export":
      return !exportKept(facts.archives.get(parsed.exportId), parsed.generation);
    case "health":
      return false;
  }
}

/**
 * The orphan decision for one stored object (security-design section 7 table plus the export
 * sweep rules of section 6): `delete` when its record is missing or closed and it is at least an
 * hour old, `too-young` within the grace, `keep` otherwise. A key outside the fixed forms is kept
 * and left for a person to look at: the sweep never removes what it cannot name.
 */
export function orphanDecision(
  object: StoredObject,
  facts: SweepFacts,
  now: number,
): OrphanDecision {
  const gone = recordGone(object.key, facts);
  if (gone !== true) return "keep";
  return now - object.lastModified >= ORPHAN_GRACE_MS ? "delete" : "too-young";
}

/** The IDs a listing's keys name, so the sweep reads only those rows. */
export function idsNamed(keys: readonly string[]): {
  readonly testBillIds: string[];
  readonly uploadIds: string[];
  readonly exportIds: string[];
} {
  const bills = new Set<string>();
  const uploads = new Set<string>();
  const exports = new Set<string>();
  for (const key of keys) {
    const parsed = parseTestSetKey(key);
    if (!parsed) continue;
    if ("testBillId" in parsed) bills.add(parsed.testBillId);
    if (parsed.kind === "upload-chunk") uploads.add(parsed.uploadId);
    if (parsed.kind === "export") exports.add(parsed.exportId);
  }
  return {
    testBillIds: [...bills].sort(),
    uploadIds: [...uploads].sort(),
    exportIds: [...exports].sort(),
  };
}

/** A quarantined original past its delete-by time (BR2.6). */
export function quarantineExpired(file: Pick<BillFileRecord, "kind" | "deleteBy">, now: number) {
  return (
    file.kind === "quarantined-original" &&
    file.deleteBy !== undefined &&
    Date.parse(file.deleteBy) <= now
  );
}

/** An open upload past its 24-hour life (CN-TQ1). */
export function uploadAbandoned(
  upload: Pick<UploadSessionRecord, "state" | "expiresAt">,
  now: number,
) {
  return upload.state === "open" && Date.parse(upload.expiresAt) <= now;
}

/** A `ready` archive past its hour (security-design section 6). */
export function archiveExpired(
  archive: Pick<ExportArchiveRecord, "state" | "expiresAt">,
  now: number,
) {
  return (
    archive.state === "ready" &&
    archive.expiresAt !== undefined &&
    Date.parse(archive.expiresAt) <= now
  );
}

/** A closed row past its keep time: uploads 7 days, archives 30 days after they close. */
export function closedRowDue(closedAt: string | undefined, keepMs: number, now: number): boolean {
  return closedAt !== undefined && Date.parse(closedAt) + keepMs <= now;
}

/** An original the render job stopped trying (infrastructure R-12; alert (k)). */
export function renderGaveUp(
  file: Pick<BillFileRecord, "kind" | "renderAttempts" | "pagesRendered" | "pageCount">,
): boolean {
  return (
    file.kind === "quarantined-original" &&
    file.renderAttempts >= MAX_RENDER_ATTEMPTS &&
    file.pagesRendered < file.pageCount
  );
}
