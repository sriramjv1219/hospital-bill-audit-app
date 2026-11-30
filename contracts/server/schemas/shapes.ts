import "server-only";
import { z } from "zod";
import { fraction, ids, instant, paise, versionLabel } from "@/contracts/server/schemas/primitives";

/*
 * Shared shapes from entities.md (C3, C5, C6). Each is declared once as a strict zod
 * schema; its TypeScript type is derived from it in contracts/types (TS-1, NFR7.2).
 * Unknown fields are refused at every depth.
 */

const shortText = z.string().min(1).max(200);

/** Map of reference list name to version (FR8.17). */
export const referenceDataVersions = z.record(versionLabel, versionLabel);

/** A box on a page, each side a fraction of the page size (C3 Position). */
export const Position = z.strictObject({
  page: z.int().min(1).max(1000),
  box: z.strictObject({ x: fraction, y: fraction, w: fraction, h: fraction }),
});

/** One value as printed, with its confidence (C3 ReadValue; values never converted, BR9.3). */
export const ReadValue = z.strictObject({
  field: z.string().min(1).max(64),
  text: z.string().max(2000),
  confidence: fraction,
  position: Position,
});

/** One table line as printed (C3 ReadLine). */
export const ReadLine = z.strictObject({
  cells: z.array(ReadValue).max(64),
  position: Position,
});

/** The reader-neutral result for one page (C3 PageReading). */
export const PageReading = z.strictObject({
  readerName: versionLabel,
  readerVersion: versionLabel,
  pageNumber: z.int().min(1).max(1000),
  pageOfPage: z
    .strictObject({ current: z.int().min(1).optional(), total: z.int().min(1).optional() })
    .optional(),
  legibility: fraction,
  headerFields: z.array(ReadValue).max(200),
  lineItems: z.array(ReadLine).max(2000),
  totals: z.array(ReadValue).max(200),
  dischargeSummaryFields: z.array(ReadValue).max(200),
  unreadLines: z.array(z.strictObject({ position: Position, reason: shortText })).max(2000),
});

/** A check's state and thresholds as pinned in a snapshot (C6 CheckSetting). */
export const CheckSetting = z.strictObject({
  checkId: ids.CheckId,
  state: z.enum(["live", "shadow", "off"]),
  thresholds: z.record(z.string(), z.unknown()),
});

/** Which findings count as Complex (C6 LabellingSettings). */
export const LabellingSettings = z.strictObject({
  complexCategories: z.array(z.string().min(1).max(64)),
  medicalNecessityIsComplex: z.boolean(),
  complexValueThreshold: paise("LabellingSettings.complexValueThreshold").optional(),
});

/** The pinned rule-library content for one run; immutable once published (C6, BR8.2). */
export const RuleSnapshot = z.strictObject({
  schemaVersion: z.int().min(1),
  ruleLibraryVersion: versionLabel,
  referenceDataVersions,
  checks: z.array(CheckSetting),
  referenceItems: z.record(z.string(), z.unknown()),
  catalogue: z.record(z.string(), z.unknown()),
  labellingSettings: LabellingSettings,
});

/** What session-privacy records while a session is ENDING (BR5.10). */
export const EndingProgress = z.strictObject({
  reason: z.enum(["finished", "idle", "discarded"]),
  jobCancelled: z.boolean(),
  consentedRecordStep: z.enum(["pending", "stored", "dropped", "not-needed"]),
  ownersConfirmed: z.array(z.string().min(1).max(64)),
  endingSince: instant,
});

/** What each owner keeps once deletion of a session has started (BR5.9). */
export const ClosedSessionMarker = z.strictObject({
  sessionId: ids.SessionId,
  closedAt: instant,
});

const wholeCount = z.int().min(0);
const countsByLabel = z.record(z.string().min(1).max(64), wholeCount);

/**
 * The accuracy runner's result file (C5): IDs and scores only; any unlisted field at any
 * depth is refused with `UNLISTED_FIELD` by the version-first reader (BR4.1, BR4.2, NFR16.1).
 */
export const AccuracyRunResult = z.strictObject({
  schemaVersion: z.int().min(1),
  runId: z.string().min(1).max(64),
  ranAt: instant,
  readerName: versionLabel,
  readerVersion: versionLabel,
  promptOrModelVersion: versionLabel,
  ruleLibraryVersion: versionLabel,
  referenceDataVersions,
  serviceApproved: z.boolean(),
  perBill: z.array(
    z.strictObject({
      testBillId: ids.TestBillId,
      lineAccuracy: fraction,
      format: z.enum(["pdf", "photo"]),
    }),
  ),
  lineAccuracyPdf: fraction,
  lineAccuracyPhoto: fraction,
  perCheck: z.array(
    z.strictObject({
      checkId: ids.CheckId,
      billsWithError: wholeCount,
      billsWithout: wholeCount,
      precision: fraction,
      missedIssueRate: fraction,
    }),
  ),
  coverage: z.strictObject({
    byState: countsByLabel,
    byHospitalType: countsByLabel,
    byProcedure: countsByLabel,
    byFormat: countsByLabel,
    byCaptureQuality: countsByLabel,
  }),
});

// ---------- C1 response shapes used by the skeleton ----------

/** C1 job progress, polled every 3 seconds (D-CD2). `failedPages` is an additive field. */
export const Progress = z.strictObject({
  jobState: z.enum(["queued", "running", "completed", "failed", "timed-out", "cancelled"]),
  steps: z.array(
    z.strictObject({
      step: z.enum(["read", "bill-model", "checks", "findings", "report"]),
      state: z.enum(["pending", "running", "done", "failed"]),
    }),
  ),
  reportReady: z.boolean(),
  tooLong: z.boolean(),
  firstLookReady: z.boolean(),
  /** Pages that could not be read; the page shows as failed in progress (READ_FAILED handling). */
  failedPages: wholeCount,
});

/** C1 document checklist (FR4.6, FR4.7, FR4.10). */
export const Checklist = z.strictObject({
  present: z.array(z.string().max(64)),
  missing: z.array(z.string().max(64)),
  optional: z.array(z.string().max(64)),
  pagePrompts: z.array(
    z.strictObject({
      fileId: ids.FileId,
      pageNumber: z.int().min(1),
      prompt: z.enum([
        "missing-page",
        "duplicate-page",
        "out-of-order",
        "unreadable",
        "not-a-hospital-document",
        "summary-bill",
      ]),
    }),
  ),
});

/** C1 first look: a count and topics only, no class label or rupee total (D-US14). */
export const FirstLook = z.strictObject({
  count: wholeCount,
  topics: z.array(z.string().max(64)),
});

/** C1 value as shown to the user, with its confidence. */
export const ConfidentValue = z.strictObject({
  value: z.string().max(2000),
  confidence: fraction,
  confirmed: z.boolean(),
});

/** When the family is checking: the answer to "When are you checking?" (US2.11). */
export const BillStage = z.enum(["still-in-hospital", "at-discharge", "already-paid"]);

/** C1 case details for confirmation (FR3.2). Owned by bill-analysis; minimal skeleton shape. */
export const CaseView = z.strictObject({
  hospitalName: ConfidentValue.optional(),
  hospitalCity: ConfidentValue.optional(),
  admissionDate: ConfidentValue.optional(),
  dischargeDate: ConfidentValue.optional(),
  treatmentType: ConfidentValue.optional(),
  paymentMode: ConfidentValue.optional(),
  insurerOrTpa: ConfidentValue.optional(),
  billStage: BillStage.optional(),
  billStageMismatch: z.boolean(),
});

/** C1 line as read. Owned by bill-analysis; minimal skeleton shape. */
export const LineView = z.strictObject({
  lineId: ids.LineId,
  sourcePage: z.int().min(1),
  originalDescription: z.string().max(2000),
  category: z.string().min(1).max(64),
  netAmount: ConfidentValue,
  confirmed: z.boolean(),
});

/** C1 `GET /lines` body. Owned by bill-analysis; minimal skeleton shape. */
export const LinesView = z.strictObject({
  lines: z.array(LineView),
  unreadLines: z.array(z.strictObject({ sourcePage: z.int().min(1), reason: shortText })),
  toConfirm: z.array(ids.LineId),
});

// ---------- Provider-owned shapes, minimal for the skeleton ----------

/**
 * The result of reading one page. Owned by bill-analysis (U4). Change note CN-8 extends it
 * additively: `state` gains `unreadable` (BR1.3), and the result carries the page's legibility,
 * its printed page-of-page marker and the reader's name and version (BR1.1). Values read from
 * the page are kept by bill-analysis and never returned here.
 */
export const ExtractionResult = z.strictObject({
  extractionId: ids.ExtractionId,
  pageId: ids.PageId,
  state: z.enum(["read", "failed", "unreadable"]),
  lineCount: wholeCount,
  legibility: fraction.optional(),
  pageOfPage: z
    .strictObject({ current: z.int().min(1).optional(), total: z.int().min(1).optional() })
    .optional(),
  readerName: versionLabel.optional(),
  readerVersion: versionLabel.optional(),
});

/**
 * One check's outcome for a run. Owned by bill-analysis (U4); minimal skeleton shape.
 * Every outcome in the skeleton is `could-not-run` with the note `stand-in`.
 */
export const CheckOutcome = z.strictObject({
  checkId: ids.CheckId,
  outcome: z.enum(["finding", "no-finding", "could-not-run"]),
  note: z.string().max(64).optional(),
});

/**
 * The report content rendered on the device and in the PDF (ADR-007). Owned by
 * findings-report (U6), whose Functional Design fixes the seven report parts; this is
 * the minimal stub shape. Text shown to people comes from the text catalogue by key.
 */
export const ReportContent = z.strictObject({
  reportId: ids.ReportId,
  revision: z.int().min(1),
  /** Always `stand-in-test-report` in the skeleton: says plainly it is test output (BR10.4). */
  kind: z.enum(["stand-in-test-report"]),
  summaryKey: z.string().min(1).max(64),
  checks: z.array(z.strictObject({ checkId: ids.CheckId, outcome: z.enum(["not-run"]) })),
  findingCount: wholeCount,
  ruleLibraryVersion: versionLabel,
  referenceDataVersions,
  generatedAt: instant,
});

/** A consistency issue in the bill model. Owned by bill-analysis (U4); minimal shape. */
export const ConsistencyIssue = z.strictObject({
  kind: z.string().min(1).max(64),
});
