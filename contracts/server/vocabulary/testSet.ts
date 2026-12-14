import "server-only";

/*
 * The lists test-set-quality (U10) shares with the offline accuracy runner (U12), copied here from
 * `units/accuracy-runner/runner/model/common.ts` and `billFiles.ts` (test-set-quality code-generation
 * Q8 A; change note CN-52). test-set-quality may not import accuracy-runner, so the lists live in
 * contracts; drift tests in `tests/unit/test-set-quality/contracts/` compare each copy with the
 * runner's own, so a change on either side fails the automatic checks.
 */

/** The formats of a test bill (the runner's BILL_FORMATS; contract C5 `perBill.format`). */
export const TEST_BILL_FORMATS = ["pdf", "photo"] as const;
/** A test bill's format. */
export type TestBillFormat = (typeof TEST_BILL_FORMATS)[number];

/** Capture quality: `digital` for a PDF bill, `good` or `poor` for a photo (the runner's CAPTURE_QUALITIES). */
export const CAPTURE_QUALITIES = ["digital", "good", "poor"] as const;
/** A capture quality. */
export type CaptureQuality = (typeof CAPTURE_QUALITIES)[number];

/** True when the capture quality fits the format (the runner's `qualityFitsFormat`). */
export function qualityFitsFormat(format: TestBillFormat, quality: CaptureQuality): boolean {
  return format === "pdf" ? quality === "digital" : quality === "good" || quality === "poor";
}

/** The Indian bill features a page line can carry (the runner's FEATURES; AC9.4.6). */
export const BILL_FEATURES = [
  "lakh-crore-grouping",
  "table-across-pages",
  "handwritten-note",
  "drug-line",
] as const;
/** A page-line feature tag. */
export type BillFeature = (typeof BILL_FEATURES)[number];

/** A coverage label: lower-case words joined by hyphens, at most 64 characters (the runner's CoverageLabel). */
export const COVERAGE_LABEL_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A page file of a bill folder: `pages/page-NN.pdf` or `.png` (the runner's PAGE_FILE_PATTERN). */
export const PAGE_FILE_PATTERN = /^pages\/page-\d{2}\.(pdf|png)$/;

/** A cell field name of a page line (the runner's `Cell.field`). */
export const CELL_FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** The most characters of one cell's text (the runner's `Cell.text`). */
export const CELL_TEXT_MAX = 2000;

/** The sources of a test bill (BR1.1, BR1.2): there is no public-post source. */
export const TEST_BILL_SOURCES = ["consented", "synthetic", "beta"] as const;
/** A test bill's source. */
export type TestBillSource = (typeof TEST_BILL_SOURCES)[number];

/** The states of a test bill (functional-spec.md section 4). */
export const TEST_BILL_STATES = [
  "awaiting-redaction",
  "awaiting-check",
  "in-set",
  "withdrawn",
] as const;
/** A test bill's state. */
export type TestBillState = (typeof TEST_BILL_STATES)[number];

/** The register-only bill types (BR1.4): in neither the runner's coverage file nor C5. */
export const BILL_TYPES = ["itemised", "summary", "interim", "final"] as const;
/** A bill type. */
export type BillType = (typeof BILL_TYPES)[number];

/**
 * Why a test-set deletion happened, recorded as a DeletionEvent and never deleted (BR2.3, BR11.6;
 * FD review-02 R-13: every sweep deletion has its kind).
 */
export const DELETION_EVENT_KINDS = [
  "identifier-found",
  "quarantine-expired",
  "archive-withdrawn",
  "archive-expired",
  "upload-abandoned",
  "lost-in-restore",
] as const;
/** A deletion event kind. */
export type DeletionEventKind = (typeof DELETION_EVENT_KINDS)[number];

/** The shortfalls a refused promotion names inside PROMOTION_GATE_FAILED (functional-spec.md section 9). */
export const SHORTFALLS = [
  "library-changed-since-run",
  "newer-run-exists",
  "no-real-bills",
  "already-live",
  "not-measured",
  "bills-with-error",
  "bills-without",
  "precision",
] as const;
/** A promotion shortfall. */
export type Shortfall = (typeof SHORTFALLS)[number];

/**
 * The notice every synthetic test-set manifest carries (the runner's SYNTHETIC_NOTICE, copied so
 * test-set-quality never imports accuracy-runner; a drift test keeps the two equal). A synthetic
 * set whose manifest carries any other notice is refused (BR1.5).
 */
export const SYNTHETIC_NOTICE = "SYNTHETIC - NOT REAL DATA - made up for software tests";
