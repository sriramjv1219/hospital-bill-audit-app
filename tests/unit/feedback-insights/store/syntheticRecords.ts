// Synthetic consented records and their group rows for the record-store tests (plan Step 8). Every
// value is made up; no real or redacted bill is used.
import { newId } from "@/contracts/server/ids/newId";
import type { CheckId } from "@/contracts/types/ids";
import type { RatingReason } from "@/contracts/server/vocabulary/feedback";
import {
  deleteByOf,
  storedHourOf,
  type StoredCaseRecord,
} from "@/units/feedback-insights/model/record";
import { NOT_RECORDED, type GroupRow } from "@/units/feedback-insights/model/storeRows";

/** A fresh record ID: 22 random URL-safe characters (TS-4). */
export function newRecordId(): string {
  return newId("JobId").slice("job_".length);
}

/** One synthetic finding of a record. */
export interface SyntheticFinding {
  readonly checkIds?: readonly string[];
  readonly rating?: "helpful" | "not-helpful" | "wrong";
  readonly reason?: RatingReason;
}

/** What a synthetic record is made of. */
export interface SyntheticRecordInput {
  readonly now: number;
  readonly hospital?: string;
  readonly city?: string;
  readonly procedures?: readonly string[];
  readonly findings?: readonly SyntheticFinding[];
  /** The storing time; `now` when absent (BR6.1). */
  readonly storedAt?: number;
}

/** A synthetic stored record. */
export function syntheticRecord(input: SyntheticRecordInput): StoredCaseRecord {
  const storedHour = storedHourOf(input.storedAt ?? input.now);
  const findings = input.findings ?? [{ checkIds: ["chk_dup-01"] }];
  return {
    recordId: newRecordId(),
    schemaVersion: 1,
    storedHour: new Date(storedHour).toISOString(),
    deleteBy: new Date(deleteByOf(storedHour)).toISOString(),
    ...(input.hospital === undefined ? {} : { hospital: input.hospital }),
    ...(input.city === undefined ? {} : { city: input.city }),
    procedures: [...(input.procedures ?? [])],
    diagnoses: [],
    proceduresNotOnList: 0,
    diagnosesNotOnList: 0,
    lines: [
      {
        lineRef: "L1",
        description: "Unmatched Pharmacy (drugs) line",
        category: "Pharmacy (drugs)",
        dayOfStay: "1",
        netAmount: 10_000,
      },
    ],
    findings: findings.map((f, index) => ({
      findingRef: `F${index + 1}`,
      checkIds: (f.checkIds ?? ["chk_dup-01"]).map((id) => id as CheckId),
      category: "Pharmacy (drugs)" as const,
      findingClass: "likely-error" as const,
      confidence: "high" as const,
      affectedAmount: 5_000,
      route: "ask-the-hospital" as const,
      lineRefs: ["L1"],
      ...(f.rating ? { rating: f.rating } : {}),
      ...(f.reason ? { ratingReason: f.reason } : {}),
    })),
  };
}

/** A group key: lower-cased with spaces collapsed, or `(not recorded)` (BR7.2). */
function keyOf(value: string | undefined): string {
  const key = value?.toLowerCase().replace(/\s+/g, " ").trim();
  return key ? key : NOT_RECORDED;
}

/**
 * The record's group rows at the BR7.2 grain: one per finding, per procedure and per unique check
 * ID, with `recordFirst` on the lowest finding ref of each (procedure, check ID) (R-03, R-04, R-14).
 * The real builder is `RecordBuilder` (plan Step 18); this one serves the store tests.
 */
export function syntheticGroups(record: StoredCaseRecord): GroupRow[] {
  const procedures = record.procedures.length > 0 ? record.procedures : [NOT_RECORDED];
  const seen = new Set<string>();
  const rows: GroupRow[] = [];
  for (const finding of record.findings) {
    for (const procedure of procedures) {
      for (const checkId of [...new Set(finding.checkIds)]) {
        const pair = JSON.stringify([procedure, checkId]);
        const recordFirst = !seen.has(pair);
        seen.add(pair);
        rows.push({
          recordId: record.recordId,
          findingRef: finding.findingRef,
          procedure,
          checkId: checkId as GroupRow["checkId"],
          hospitalKey: keyOf(record.hospital),
          cityKey: keyOf(record.city),
          deleteBy: record.deleteBy,
          ...(finding.rating ? { rating: finding.rating } : {}),
          ...(finding.ratingReason ? { reason: finding.ratingReason } : {}),
          recordFirst,
        });
      }
    }
  }
  return rows;
}
