import "server-only";
import { z } from "zod";
import type {
  PromotionBasis,
  PromotionShortfall,
  TestSetCheckClass,
} from "@/contracts/types/interfaces/units";
import {
  fraction,
  ids,
  instant,
  sha256Hex,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";
import { CHECK_CLASSES } from "@/contracts/server/declarations/checkDeclarations";
import type { TestBillRecord } from "@/units/test-set-quality/model/entities";

/*
 * Accuracy runs, promotion records and exports of the test set (functional-design entities.md
 * Part 3 and AccuracyExport; BR7, BR8, BR9; security-design sections 6 and 8; code-generation
 * Step 43). The records are strict zod shapes the two stores both hand out. The gate, the dashboard
 * figures, the export sizing and the served-parts bit set are pure functions, so each rule is
 * tested on its own with made-up numbers.
 */

/** One imported run (entities.md AccuracyRun; BR7.5): exactly the C5 fields plus who and when. */
export const AccuracyRunRecord = z.strictObject({
  accuracyRunId: ids.AccuracyRunId,
  runId: AccuracyRunResult.shape.runId,
  fileSha256: sha256Hex,
  ranAt: instant,
  readerName: AccuracyRunResult.shape.readerName,
  readerVersion: AccuracyRunResult.shape.readerVersion,
  promptOrModelVersion: AccuracyRunResult.shape.promptOrModelVersion,
  ruleLibraryVersion: versionLabel,
  referenceDataVersions: AccuracyRunResult.shape.referenceDataVersions,
  serviceApproved: z.boolean(),
  perBill: AccuracyRunResult.shape.perBill,
  lineAccuracyPdf: fraction,
  lineAccuracyPhoto: fraction,
  perCheck: AccuracyRunResult.shape.perCheck,
  coverage: AccuracyRunResult.shape.coverage,
  importedBy: ids.StaffId,
  importedAt: instant,
});
/** An imported accuracy run. */
export type AccuracyRunRecord = z.output<typeof AccuracyRunRecord>;

/** The states of a promotion record (functional-spec state machine; BR8.7, BR8.12). */
export const PROMOTION_STATUSES = ["pending", "applied", "failed"] as const;
/** A promotion record's status. */
export type PromotionStatus = (typeof PROMOTION_STATUSES)[number];

/**
 * Why a promotion record failed: `basis-changed` (the second basis read or the version check in
 * rules-access found the library changed; CN-TQ3), `not-applied` (settled as not live with this
 * ID; BR8.12), or the error code rules-access refused with (BR8.7).
 */
export const FailedReason = z.string().regex(/^(?:basis-changed|not-applied|[A-Z][A-Z_]{1,39})$/);

/** The precision targets (BR8.4): 90% for Likely error and no-class, 75% for Worth asking. */
export const PRECISION_TARGETS = {
  "likely-error": 0.9,
  "worth-asking": 0.75,
  "no-class": 0.9,
} as const;

/** One promotion record (entities.md PromotionRecord; security-design section 8). */
export const PromotionRecord = z.strictObject({
  promotionId: ids.PromotionId,
  checkId: ids.CheckId,
  accuracyRunId: ids.AccuracyRunId,
  /** The version in force at the first basis read (BR8.2, BR8.11). */
  ruleLibraryVersion: versionLabel,
  realBillsInRun: z.int().min(1).max(100_000),
  checkClass: z.enum(CHECK_CLASSES),
  target: z.union([z.literal(0.9), z.literal(0.75)]),
  billsWithError: z.int().min(10).max(1_000_000),
  billsWithout: z.int().min(30).max(1_000_000),
  measuredPrecision: fraction,
  status: z.enum(PROMOTION_STATUSES),
  failedReason: FailedReason.optional(),
  promotedBy: ids.StaffId,
  requestedAt: instant,
  settledAt: instant.optional(),
});
/** A promotion record. */
export type PromotionRecord = z.output<typeof PromotionRecord>;

/** One export of real bills (entities.md AccuracyExport): IDs and the fingerprint only. */
export const AccuracyExportRecord = z.strictObject({
  exportId: ids.ExportId,
  testBillIds: z.array(ids.TestBillId).min(1).max(500),
  sha256: sha256Hex,
  exportedBy: ids.StaffId,
  exportedAt: instant,
});
/** An accuracy export. */
export type AccuracyExportRecord = z.output<typeof AccuracyExportRecord>;

// ---------- Exact fractions (BR8.5) ----------

const TEN = BigInt(10);

/** A non-negative fraction as an exact numerator and denominator. */
export interface Exact {
  readonly num: bigint;
  readonly den: bigint;
}

/**
 * The exact decimal value of a finite, non-negative number as the result file wrote it
 * (`String(n)` is the shortest decimal that reads back as `n`, so 0.9 is 9/10 and 0.8999 is
 * 8999/10000). Exponent forms such as `1e-7` are handled.
 */
export function exactOf(value: number): Exact {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("not a non-negative fraction");
  const [mantissa, exponentText] = String(value).split("e");
  const exponent = exponentText ? Number(exponentText) : 0;
  const [whole, decimals = ""] = mantissa.split(".");
  let num = BigInt(whole + decimals);
  let den = TEN ** BigInt(decimals.length);
  if (exponent > 0) num *= TEN ** BigInt(exponent);
  if (exponent < 0) den *= TEN ** BigInt(-exponent);
  return { num, den };
}

/** `a < b`, exactly, by cross-multiplication (never as a float). */
export function lessThan(a: number, b: number): boolean {
  const x = exactOf(a);
  const y = exactOf(b);
  return x.num * y.den < y.num * x.den;
}

// ---------- Versions ----------

/** The number of a library label `<number>.<yyyy-mm-dd>`, or `undefined` when it is not one. */
export function versionNumber(label: string): number | undefined {
  const match = /^([1-9][0-9]{0,8})\.\d{4}-\d{2}-\d{2}$/.exec(label);
  return match ? Number(match[1]) : undefined;
}

/**
 * Whether a run still measures the library as it now stands (BR8.2, RF1 A): its version is at or
 * after the last version that held a change of a kind other than promotion.
 */
export function measuresLibrary(
  run: { ruleLibraryVersion: string },
  basis: PromotionBasis,
): boolean {
  const own = versionNumber(run.ruleLibraryVersion);
  const last = versionNumber(basis.lastNonPromotionVersion);
  return own !== undefined && last !== undefined && own >= last;
}

/** The newer of two runs: the later `ranAt`, ties broken by the larger `runId` (reliability 2). */
export function isNewer(a: AccuracyRunRecord, b: AccuracyRunRecord): boolean {
  const at = Date.parse(a.ranAt) - Date.parse(b.ranAt);
  return at !== 0 ? at > 0 : a.runId > b.runId;
}

/** Runs newest first (BR9.1, BR9.4). */
export function newestFirst(runs: readonly AccuracyRunRecord[]): AccuracyRunRecord[] {
  return [...runs].sort((a, b) => (isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0));
}

// ---------- The promotion gate (BR8.2 to BR8.10) ----------

/** The fewest bills with the error and without it a check must be measured on (BR8.3). */
export const MIN_BILLS_WITH_ERROR = 10;
export const MIN_BILLS_WITHOUT = 30;

/** What the gate is given. */
export interface GateInput {
  readonly checkId: string;
  readonly checkClass: TestSetCheckClass;
  readonly run: AccuracyRunRecord;
  /** Every other imported run. */
  readonly otherRuns: readonly AccuracyRunRecord[];
  /** The run's bills registered as consented or beta (BR8.10). */
  readonly realBills: number;
  readonly basis: PromotionBasis;
}

/**
 * The promotion gate (BR8.2 to BR8.6, BR8.8, BR8.10; RF1 A, RF2 A): every shortfall, in this
 * order. A check the run did not measure is `not-measured` and has no count or precision shortfall.
 */
export function gate(input: GateInput): PromotionShortfall[] {
  const out: PromotionShortfall[] = [];
  const { run, basis } = input;
  if (basis.changedSinceRun) out.push({ kind: "library-changed-since-run" });
  if (input.otherRuns.some((other) => isNewer(other, run) && measuresLibrary(other, basis)))
    out.push({ kind: "newer-run-exists" });
  if (input.realBills < 1) out.push({ kind: "no-real-bills", measured: 0, required: 1 });
  if (basis.checkState === "live") out.push({ kind: "already-live" });
  const measured = run.perCheck.find((c) => c.checkId === input.checkId);
  if (!measured) {
    out.push({ kind: "not-measured" });
    return out;
  }
  if (measured.billsWithError < MIN_BILLS_WITH_ERROR)
    out.push({
      kind: "bills-with-error",
      measured: measured.billsWithError,
      required: MIN_BILLS_WITH_ERROR,
    });
  if (measured.billsWithout < MIN_BILLS_WITHOUT)
    out.push({
      kind: "bills-without",
      measured: measured.billsWithout,
      required: MIN_BILLS_WITHOUT,
    });
  const target = PRECISION_TARGETS[input.checkClass];
  if (lessThan(measured.precision, target))
    out.push({ kind: "precision", measured: measured.precision, required: target });
  return out;
}

/** The bills of a run registered as real (consented or beta), whatever their state now (BR8.10). */
export function realBillsOf(
  run: AccuracyRunRecord,
  bills: ReadonlyMap<string, Pick<TestBillRecord, "source">>,
): number {
  let n = 0;
  for (const b of run.perBill) {
    const source = bills.get(b.testBillId)?.source;
    if (source === "consented" || source === "beta") n += 1;
  }
  return n;
}

/** How many of a run's bills are withdrawn now (BR6.7; AC9.3.2, AC9.3.3). */
export function withdrawnSinceOf(
  run: Pick<AccuracyRunRecord, "perBill">,
  withdrawn: ReadonlySet<string>,
): number {
  return run.perBill.filter((b) => withdrawn.has(b.testBillId)).length;
}

/** Whether two basis reads differ in a way that ends the promotion (reliability-design 2). */
export function basisChanged(first: PromotionBasis, second: PromotionBasis): boolean {
  return (
    first.versionInForce !== second.versionInForce ||
    first.changedSinceRun !== second.changedSinceRun ||
    first.checkState !== second.checkState
  );
}

// ---------- The dashboard (BR9.1 to BR9.4) ----------

/** The reading targets (BR9.4; NFR4): 95% for PDFs, 90% for photos. */
export const READING_TARGETS = { pdf: 0.95, photo: 0.9 } as const;
/** Runs shown in a trend (BR9.4). */
export const TREND_RUNS = 10;

/** One figure: the newest value, the one before, up to 10 runs newest first, and the flag. */
export interface Figure {
  readonly latest: number;
  readonly previous?: number;
  readonly trend: readonly {
    readonly accuracyRunId: AccuracyRunRecord["accuracyRunId"];
    readonly value: number;
  }[];
  readonly target: number;
  readonly flagged: boolean;
}

/** A figure over runs newest first; `pick` answers the run's value, or `undefined` when it has none. */
export function figureOf(
  runs: readonly AccuracyRunRecord[],
  pick: (run: AccuracyRunRecord) => number | undefined,
  target: number,
): Figure | undefined {
  const trend = runs.slice(0, TREND_RUNS).flatMap((run) => {
    const value = pick(run);
    return value === undefined ? [] : [{ accuracyRunId: run.accuracyRunId, value }];
  });
  const first = runs[0] ? pick(runs[0]) : undefined;
  if (first === undefined) return undefined;
  const previous = trend[1]?.value;
  return {
    latest: first,
    ...(previous !== undefined ? { previous } : {}),
    trend,
    target,
    flagged: lessThan(first, target),
  };
}

/**
 * The overall missed-issue rate (BR9.3): the per-check rates weighted by bills with the error, or
 * `undefined` ("not measured") when no check has such a bill.
 */
export function missedIssueRateOf(run: Pick<AccuracyRunRecord, "perCheck">): number | undefined {
  let weighted = 0;
  let bills = 0;
  for (const c of run.perCheck) {
    weighted += c.missedIssueRate * c.billsWithError;
    bills += c.billsWithError;
  }
  return bills === 0 ? undefined : weighted / bills;
}

// ---------- Export sizing and parts (security-design section 6; TS-5) ----------

/** The largest archive (NFR7.11): 2 GiB. */
export const MAX_EXPORT_BYTES = 2 * 1024 * 1024 * 1024;
/** One served part (security-design section 6): 4 MiB. */
export const EXPORT_PART_BYTES = 4 * 1024 * 1024;
/** A tar block. */
export const TAR_BLOCK = 512;

/** The bytes one file takes in an uncompressed POSIX tar: a header block and its padded content. */
export function tarEntryBytes(size: number): number {
  return TAR_BLOCK + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
}

/** The exact size of a tar of files of these sizes, with its two end blocks. */
export function tarBytes(sizes: readonly number[]): number {
  return sizes.reduce((sum, size) => sum + tarEntryBytes(size), 0) + 2 * TAR_BLOCK;
}

/** The parts of an archive of `size` bytes (1 to 512). */
export function partCountOf(size: number): number {
  return Math.max(1, Math.ceil(size / EXPORT_PART_BYTES));
}

/** The byte range of part `n` (1-based) of an archive of `size` bytes: `[start, end)`. */
export function partRange(size: number, n: number): { start: number; end: number } {
  const start = (n - 1) * EXPORT_PART_BYTES;
  return { start, end: Math.min(size, start + EXPORT_PART_BYTES) };
}

/** The part numbers recorded in a `partsServed` bit set (lowercase hex; bit 0 of byte 0 is part 1). */
export function servedParts(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hex.length / 2; i += 1) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    for (let bit = 0; bit < 8; bit += 1) if (byte & (1 << bit)) out.push(i * 8 + bit + 1);
  }
  return out;
}

/** The bit set with part `n` added (1 to 512); the set grows only as far as it needs. */
export function withPart(hex: string, n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 512) throw new RangeError("part out of range");
  const index = Math.floor((n - 1) / 8);
  const bytes: number[] = [];
  for (let i = 0; i < Math.max(hex.length / 2, index + 1); i += 1)
    bytes.push(i * 2 < hex.length ? Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) : 0);
  bytes[index] |= 1 << ((n - 1) % 8);
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether every part from 1 to `partCount` is in the bit set. */
export function allPartsServed(hex: string, partCount: number): boolean {
  const served = new Set(servedParts(hex));
  for (let n = 1; n <= partCount; n += 1) if (!served.has(n)) return false;
  return true;
}
