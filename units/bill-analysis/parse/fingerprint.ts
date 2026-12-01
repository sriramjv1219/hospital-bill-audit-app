import "server-only";
import { createHash } from "node:crypto";
import type { PageReading } from "@/contracts/types/shapes";

/**
 * The page fingerprint (BR1.6; entities.md `pageFingerprint`): SHA-256 over the reading's
 * values in order (field and text of every header field, line cell, total and summary
 * field), never over the image, and not over positions or confidences, so an exact copy of
 * a page read again gives the same fingerprint (TS-5).
 */
export function pageFingerprint(reading: PageReading): string {
  const values = {
    header: reading.headerFields.map((v) => [v.field, v.text]),
    lines: reading.lineItems.map((line) => line.cells.map((v) => [v.field, v.text])),
    totals: reading.totals.map((v) => [v.field, v.text]),
    summary: reading.dischargeSummaryFields.map((v) => [v.field, v.text]),
  };
  return createHash("sha256").update(JSON.stringify(values), "utf8").digest("hex");
}
