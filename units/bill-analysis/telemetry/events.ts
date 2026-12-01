import "server-only";
import type { LogEvent } from "@/contracts/server/log/events";

/**
 * The bill-analysis metric and log events (security-design.md section 6; change note CN-9). The
 * outcome and the kind of page are carried in the fixed event name, never in a free field.
 */
export const BILL_ANALYSIS_EVENTS = [
  "reader.page.pdf.ok",
  "reader.page.pdf.failed",
  "reader.page.ocr.ok",
  "reader.page.ocr.failed",
  "reader.probe.ok",
  "reader.probe.failed",
  "reader.probe.left-out",
  "reader.pool.process-replaced",
  "reader.pool.unhealthy",
  "bill_model.build",
  "bill_model.lines",
  "bill_model.unmatched",
  "checks.run",
  "key-ring.reloaded",
  "key-ring.reload-failed",
  "key-retirement.ran",
  "key-retirement.key-destroyed",
] as const satisfies readonly LogEvent[];

/** The page event for a page's kind and outcome: a PDF text layer, or OCR of an image. */
export function pageEvent(kind: "pdf" | "ocr", succeeded: boolean): LogEvent {
  if (kind === "pdf") return succeeded ? "reader.page.pdf.ok" : "reader.page.pdf.failed";
  return succeeded ? "reader.page.ocr.ok" : "reader.page.ocr.failed";
}
