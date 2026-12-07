import { z } from "zod";
import { TestBillIdPattern } from "@/units/accuracy-runner/shared/manifest";

/*
 * Small shared pieces of the runner's strict schemas (code-generation plan Step 3; TS-4). Every
 * label the run log may hold is a short machine label, never free text (NFR8.1).
 */

/** A test-bill ID (contracts BR3.1). */
export const TestBillId = z.string().regex(TestBillIdPattern);

/** A check ID such as `chk_cal-01` (contracts BR3.1). */
export const CheckId = z.string().regex(/^chk_[a-z][a-z0-9-]{0,59}$/);

/** A line ID: `lin_` and 22 URL-safe characters. */
export const LineId = z.string().regex(/^lin_[A-Za-z0-9_-]{22}$/);

/** A coverage label such as `karnataka` or `private`: lower-case words joined by hyphens. */
export const CoverageLabel = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** A version label (contracts `versionLabel`). */
export const VersionLabel = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/);

/** A lower-case SHA-256 in hex. */
export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/** An ISO calendar date. */
export const CalendarDate = z.iso.date();

/** A UTC instant with seconds, such as `2026-11-15T10:00:00Z`. */
export const Instant = z.iso.datetime({ offset: false, local: false });

/** A whole count. */
export const Count = z.int().min(0).max(1_000_000_000);

/** The formats of a bill (contract C5 `perBill.format`). */
export const BILL_FORMATS = ["pdf", "photo"] as const;
/** A bill format: `pdf` or `photo` (contract C5). */
export type BillFormat = (typeof BILL_FORMATS)[number];

/** Capture quality: `digital` for a PDF bill, `good` or `poor` for a photographed one (section 2.1). */
export const CAPTURE_QUALITIES = ["digital", "good", "poor"] as const;
/** A capture quality: `digital`, `good` or `poor` (section 2.1). */
export type CaptureQuality = (typeof CAPTURE_QUALITIES)[number];

/** True when the capture quality fits the format (security-design.md section 2.1). */
export function qualityFitsFormat(format: BillFormat, quality: CaptureQuality): boolean {
  return format === "pdf" ? quality === "digital" : quality === "good" || quality === "poor";
}

/**
 * The Indian bill features a line can carry, for the per-feature figures (AC9.4.6; Q3 A):
 * lakh-and-crore digit grouping, a table that runs across pages, a handwritten note, a drug line.
 */
export const FEATURES = [
  "lakh-crore-grouping",
  "table-across-pages",
  "handwritten-note",
  "drug-line",
] as const;
/** An Indian bill feature measured per line, or drug lines (AC9.4.6). */
export type Feature = (typeof FEATURES)[number];

/** One cell of a line: a field name and its printed text (security-design.md section 4.1). */
export const Cell = z.strictObject({
  field: z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/),
  text: z.string().max(2000),
});
/** One checked cell of a line (security-design.md section 4.1). */
export type Cell = z.output<typeof Cell>;
