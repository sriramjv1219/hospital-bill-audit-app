import "@/units/feedback-insights/boundary";
import { z } from "zod";
import { ids, instant, paise, quantity } from "@/contracts/server/schemas/primitives";
import { FINDING_ROUTES } from "@/contracts/server/schemas/reportContent";
import {
  PlanChoice,
  RATINGS,
  RatingReason,
  reasonFitsRating,
} from "@/contracts/server/vocabulary/feedback";
import { Category } from "@/contracts/server/vocabulary/vocabulary";

/*
 * The stored consented record (entities.md StoredCaseRecord, RecordLine, RecordFinding; BR5.1 to
 * BR5.14, BR6.1, BR6.2; NFR8.1, NFR14.2). Every schema is strict, so a field that is not listed
 * here is refused and never stored (BR5.1). The record holds no session ID, case ID, line ID,
 * finding ID, calendar date, bill text, patient identifier or mark.
 */

/** The record schema version this code writes and reads; any other version is refused. */
export const RECORD_SCHEMA_VERSION = 1;
/** The largest stored record, as UTF-8 JSON (NFR14.2). */
export const MAX_RECORD_BYTES = 64 * 1024;
/** The most lines a stored record holds. */
export const MAX_RECORD_LINES = 200;
/** The most findings a stored record holds. */
export const MAX_RECORD_FINDINGS = 50;
/** The most procedures, and the most diagnoses, a stored record holds (BR5.14). */
export const MAX_CLINICAL_TERMS = 10;
/** How long a record is kept: exactly 90 days from its storing hour (BR6.2). */
export const RECORD_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** A record ID: 128 random bits as 22 URL-safe base64 characters, derived from nothing (BR5.9). */
export const RecordId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/** A record ID. */
export type RecordId = z.output<typeof RecordId>;

/** A record-local line reference, `L1`, `L2`, ... (BR5.2). */
export const LineRef = z.string().regex(/^L[1-9]\d{0,2}$/);
/** A record-local finding reference, `F1`, `F2`, ... (BR5.2). */
export const FindingRef = z.string().regex(/^F[1-9]\d{0,1}$/);

/** A standard name from the rule library's term lists (BR5.14). */
const standardName = z.string().min(1).max(200);
/** A day of the stay: `1`, `2`, ..., `before-admission` or `unknown` (BR5.3). */
const DayOfStay = z.string().regex(/^([1-9]\d{0,3}|before-admission|unknown)$/);
/** A 10-year age band such as `30-39` (BR5.7). */
const AGE_BAND = /^(\d{0,2})0-(\d{0,2})9$/;
/** True for a band `n0-n9` whose two tens agree, such as `30-39` or `0-9`. */
export function isAgeBand(band: string): boolean {
  const match = AGE_BAND.exec(band);
  return match !== null && match[1] === match[2];
}
const AgeBand = z.string().refine(isAgeBand, "not a 10-year band");
/** A year and month, such as `2026-11` (BR5.4). */
const YearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

/** One bill line inside a stored record, without its bill text (entities.md RecordLine). */
export const RecordLine = z.strictObject({
  lineRef: LineRef,
  /** The standard catalogue description, or `Unmatched <category> line` (BR5.5). */
  description: z.string().min(1).max(2000),
  category: Category,
  lineKind: z.enum(["charge", "reversal", "round-off", "carry-in"]).optional(),
  dayOfStay: DayOfStay,
  quantity: quantity.optional(),
  unitRate: paise("BillLine.unitRate").optional(),
  grossAmount: paise("BillLine.grossAmount").optional(),
  discount: paise("BillLine.discount").optional(),
  tax: paise("BillLine.tax").optional(),
  netAmount: paise("BillLine.netAmount").optional(),
});
/** One bill line inside a stored record. */
export type RecordLine = z.output<typeof RecordLine>;

/** One finding inside a stored record, with the family's final rating (entities.md RecordFinding). */
export const RecordFinding = z
  .strictObject({
    findingRef: FindingRef,
    checkIds: z.array(ids.CheckId).min(1).max(20),
    category: Category,
    findingClass: z.enum(["likely-error", "worth-asking", "explained"]),
    confidence: z.enum(["high", "medium", "low"]),
    affectedAmount: paise("Finding.affectedAmount"),
    route: z.enum(FINDING_ROUTES),
    lineRefs: z.array(LineRef).max(MAX_RECORD_LINES),
    rating: z.enum(RATINGS).optional(),
    ratingReason: RatingReason.optional(),
  })
  .refine(
    (f) =>
      f.ratingReason === undefined ||
      (f.rating !== undefined &&
        reasonFitsRating({ rating: f.rating, fixedReason: f.ratingReason })),
    { message: "the reason does not belong to the rating", path: ["ratingReason"] },
  );
/** One finding inside a stored record. */
export type RecordFinding = z.output<typeof RecordFinding>;

/** True when `refs` are exactly `<prefix>1`, `<prefix>2`, ... in order (BR5.2). */
function inOrder(refs: readonly string[], prefix: string): boolean {
  return refs.every((ref, index) => ref === `${prefix}${index + 1}`);
}

/** The size of a value as stored: its UTF-8 JSON length in bytes. */
export function serialisedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

const RecordFields = z.strictObject({
  recordId: RecordId,
  schemaVersion: z.literal(RECORD_SCHEMA_VERSION),
  storedHour: instant,
  deleteBy: instant,
  hospital: z.string().min(1).max(200).optional(),
  city: z.string().min(1).max(100).optional(),
  ageBand: AgeBand.optional(),
  gender: z.enum(["female", "male", "other"]).optional(),
  admissionMonth: YearMonth.optional(),
  lengthOfStay: z.int().min(0).max(3650).optional(),
  procedures: z.array(standardName).max(MAX_CLINICAL_TERMS).refine(unique, "duplicate procedure"),
  diagnoses: z.array(standardName).max(MAX_CLINICAL_TERMS).refine(unique, "duplicate diagnosis"),
  proceduresNotOnList: z.int().min(0).max(10_000),
  diagnosesNotOnList: z.int().min(0).max(10_000),
  planAnswer: PlanChoice.optional(),
  lines: z.array(RecordLine).max(MAX_RECORD_LINES),
  findings: z.array(RecordFinding).max(MAX_RECORD_FINDINGS),
});

/**
 * One de-identified record of a consented session (entities.md StoredCaseRecord). The schema also
 * checks that `storedHour` is a whole hour (BR6.1), that `deleteBy` is exactly 90 days later
 * (BR6.2), that the refs run in order and every finding's line refs name a line of the record
 * (BR5.2), and that the record is at most 64 KB as stored (NFR14.2).
 */
export const StoredCaseRecord = RecordFields.superRefine((record, ctx) => {
  const stored = Date.parse(record.storedHour);
  const deleteBy = Date.parse(record.deleteBy);
  if (stored % HOUR_MS !== 0) {
    ctx.addIssue({
      code: "custom",
      message: "storedHour is not a whole hour",
      path: ["storedHour"],
    });
  }
  if (deleteBy - stored !== RECORD_RETENTION_MS) {
    ctx.addIssue({
      code: "custom",
      message: "deleteBy is not storedHour plus 90 days",
      path: ["deleteBy"],
    });
  }
  if (
    !inOrder(
      record.lines.map((l) => l.lineRef),
      "L",
    )
  ) {
    ctx.addIssue({ code: "custom", message: "line refs out of order", path: ["lines"] });
  }
  if (
    !inOrder(
      record.findings.map((f) => f.findingRef),
      "F",
    )
  ) {
    ctx.addIssue({ code: "custom", message: "finding refs out of order", path: ["findings"] });
  }
  const lineRefs = new Set(record.lines.map((l) => l.lineRef));
  if (record.findings.some((f) => f.lineRefs.some((ref) => !lineRefs.has(ref)))) {
    ctx.addIssue({ code: "custom", message: "a finding names no such line", path: ["findings"] });
  }
  if (serialisedBytes(record) > MAX_RECORD_BYTES) {
    ctx.addIssue({ code: "custom", message: "record over 64 KB", path: [] });
  }
});
/** One stored consented record. */
export type StoredCaseRecord = z.output<typeof StoredCaseRecord>;

/** The storing hour: the injected clock's time rounded down to the whole hour, UTC (BR6.1). */
export function storedHourOf(nowMs: number): number {
  return Math.floor(nowMs / HOUR_MS) * HOUR_MS;
}

/** The delete-by time: exactly 90 days after the storing hour (BR6.2). */
export function deleteByOf(storedHourMs: number): number {
  return storedHourMs + RECORD_RETENTION_MS;
}
