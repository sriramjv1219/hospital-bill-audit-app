import { z } from "zod";
import { REASON_CODES } from "@/units/accuracy-runner/shared/reasons";
import {
  Cell,
  CheckId,
  Count,
  FEATURES,
  Instant,
  LineId,
  Sha256Hex,
  TestBillId,
  VersionLabel,
} from "@/units/accuracy-runner/runner/model/common";

/*
 * The run log and the detailed report (security-design.md sections 5.3 and 5.4; monitoring-design
 * "Metrics & KPIs"; plan Step 3). The run log holds counts, figures, IDs, reason codes, versions
 * and the fingerprint only. It has no field that could hold bill content: every string is a fixed
 * label pattern, and the strict schema refuses any other field (NFR8.1). Bill content may appear
 * only in the detailed report, which is written under `local-only/` (NFR8.2).
 */

/** What happened to one listed bill (security-design.md section 4.2a). */
export const BILL_OUTCOMES = [
  "scored",
  "no-labelled-lines",
  "reader-failed",
  "checks-failed",
  "refused",
] as const;
/** A bill's outcome in the run log (NFR8.2; section 8). */
export type BillOutcome = (typeof BILL_OUTCOMES)[number];

/** A fraction with its counts, for the per-feature figures (AC9.4.6; Q3 A). */
export const FeatureFigure = z.strictObject({
  correct: Count,
  total: Count,
  /** `correct / total`, or 0 when there are no lines behind it. */
  fraction: z.number().min(0).max(1),
  /** False when no lines are behind the figure: shown as "not measured" (NFR4.6). */
  measured: z.boolean(),
});
/** One per-feature figure with its counts (AC9.4.6; NFR4.6). */
export type FeatureFigure = z.output<typeof FeatureFigure>;

/** The figures the run log can say were not measured (security-design.md section 4.3). */
export const NOT_MEASURED_FIGURES = [
  "lineAccuracyPdf",
  "lineAccuracyPhoto",
  ...FEATURES.map((f) => `feature:${f}` as const),
] as const;

/** A path of a failing field, such as `lines[3].amount`; never a value (section 8). */
const FieldPath = z.string().regex(/^[A-Za-z0-9_.[\]()-]{1,200}$/);

/** One bill's entry in the run log: its ID, outcome, reason and extra-line count. */
export const RunLogBill = z.strictObject({
  testBillId: TestBillId,
  outcome: z.enum(BILL_OUTCOMES),
  reason: z.enum(REASON_CODES).optional(),
  /** The failing field's path for a `bad-file` reason (section 8). */
  path: FieldPath.optional(),
  extraLines: Count,
  macFilesSkipped: Count,
});
/** One bill's run-log row: its outcome and counts, never its content (NFR8.2). */
export type RunLogBill = z.output<typeof RunLogBill>;

const ModelChecksums = z.record(z.string().regex(/^[@A-Za-z0-9_./-]{1,200}$/), Sha256Hex);

/** `run-log.json` (security-design.md section 5.3, with the four fields Infrastructure Design added). */
export const RunLog = z
  .strictObject({
    schemaVersion: z.literal(1),
    runId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    startedAt: Instant,
    endedAt: Instant,
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    imageId: z.string().regex(/^[A-Za-z0-9:._-]{1,128}$/),
    clean: z.boolean(),
    manifest: z.strictObject({ sha256: Sha256Hex.optional(), billsListed: Count }),
    reader: z.strictObject({
      readerName: VersionLabel.optional(),
      readerVersion: VersionLabel.optional(),
      promptOrModelVersion: VersionLabel.optional(),
      /** The model checksum set, from the reader's lock file (added by Infrastructure Design). */
      modelChecksums: ModelChecksums,
    }),
    serviceApproved: z.boolean().optional(),
    rules: z.strictObject({
      ruleLibraryVersion: VersionLabel.optional(),
      referenceDataVersions: z.record(VersionLabel, VersionLabel),
    }),
    /** The check-logic digest and the generator version, from the image (added). */
    checkLogicDigest: Sha256Hex,
    generatorVersion: VersionLabel,
    counts: z.strictObject({
      listed: Count,
      admitted: Count,
      scored: Count,
      refused: Count,
      failed: Count,
      macFilesSkipped: Count,
    }),
    /** How many bills each reason code was given to. */
    reasons: z.partialRecord(z.enum(REASON_CODES), Count),
    bills: z.array(RunLogBill).max(100_000),
    /** Figures with no bills or lines behind them: "not measured" (NFR4.6). */
    notMeasured: z.array(z.enum(NOT_MEASURED_FIGURES)).max(NOT_MEASURED_FIGURES.length),
    /** Line accuracy per Indian bill feature and for drug lines (AC9.4.6; Q3 A). */
    features: z.strictObject(
      Object.fromEntries(FEATURES.map((f) => [f, FeatureFigure])) as Record<
        (typeof FEATURES)[number],
        typeof FeatureFigure
      >,
    ),
    timing: z.strictObject({
      totalMs: Count,
      regenerationMs: Count,
      readingMs: Count,
      pagesRead: Count,
      /** Pages read per minute (added by Infrastructure Design). */
      pagesPerMinute: z.number().min(0).max(1_000_000),
    }),
    /** Reader process replacements (added by Infrastructure Design). */
    readerReplacements: Count,
    /** Why the run failed, for a run that did not complete (section 6). */
    failure: z.enum(REASON_CODES).optional(),
    failurePath: FieldPath.optional(),
    /** SHA-256 of `accuracy-result.json` as written (NFR7.5); only on a complete run. */
    fingerprint: Sha256Hex.optional(),
    complete: z.boolean(),
  })
  .superRefine((log, ctx) => {
    if (log.complete !== (log.fingerprint !== undefined)) {
      ctx.addIssue({ code: "custom", path: ["fingerprint"], message: "fingerprint iff complete" });
    }
    if (log.complete === (log.failure !== undefined)) {
      ctx.addIssue({ code: "custom", path: ["failure"], message: "failure iff not complete" });
    }
  });
/** The checked run log, the file the CI job keeps (NFR8.2; section 8). */
export type RunLog = z.output<typeof RunLog>;

/** One line in the detailed report: its page and cells. */
const ReportLine = z.strictObject({ page: z.int().min(1), cells: z.array(Cell).max(64) });

/** One bill's entry in the detailed report (security-design.md section 5.4; NFR8.2). */
export const DetailReportBill = z.strictObject({
  testBillId: TestBillId,
  /** Labelled lines with no matching read line: the expected cells. */
  missedLines: z.array(ReportLine).max(20_000),
  /** Read lines that matched no labelled line. */
  extraLines: z.array(ReportLine).max(20_000),
  /** Findings that did not name a labelled line (line checks) or fired on a bill without the issue. */
  wrongFindings: z.array(z.strictObject({ checkId: CheckId, lineIds: z.array(LineId) })),
  /** Labelled issues no correct finding covered. */
  missedIssues: z.array(z.strictObject({ checkId: CheckId, lineIds: z.array(LineId) })),
});
/** One bill's local-only detail: missed and extra lines, wrong findings and missed issues (section 5.4). */
export type DetailReportBill = z.output<typeof DetailReportBill>;

/** `local-only/detail-report.json`: never part of the result file and never carried off. */
export const DetailReport = z.strictObject({
  schemaVersion: z.literal(1),
  runId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  bills: z.array(DetailReportBill).max(100_000),
});
/** The checked local-only detailed report, never carried off (section 5.4). */
export type DetailReport = z.output<typeof DetailReport>;
