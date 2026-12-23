import { idPattern } from "@/contracts/shared/library/ids";
import { TEST_BILL_ID_PATTERN } from "@/contracts/shared/testSet/testSet";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * The export page's data (internal-ui W19; S19; NFR1.6; code-generation Step 43): the bills typed
 * for an export, checked before sending, and the export's state as the API answers it. Pure.
 */

/** The most bills one export takes (test-set-quality MAX_EXPORT_BILLS). */
export const MAX_EXPORT_BILLS = 500;

/** How often the page reads a building export's state: every 10 s (NFR1.6). */
export const POLL_MS = 10_000;

/** An export's ID. */
export const EXPORT_ID_PATTERN = idPattern("ExportId");

/** The seven states of an export (W19 step 1). */
export const EXPORT_STATES = [
  "building",
  "ready",
  "downloaded",
  "withdrawn",
  "expired",
  "deleted",
  "failed",
] as const;
export type ExportState = (typeof EXPORT_STATES)[number];

/** Each state's words (W19's table); "ready" shows the part links instead. */
export const STATE_TEXT: Readonly<Record<ExportState, TextKey>> = Object.freeze({
  building: "internal.exports.building",
  ready: "internal.exports.ready",
  downloaded: "internal.exports.downloaded",
  withdrawn: "internal.exports.withdrawn",
  expired: "internal.exports.expired",
  deleted: "internal.exports.deleted",
  failed: "internal.exports.failed",
});

/** The bills of an export, or why they cannot be sent. */
export type BillSelection =
  | { readonly ok: true; readonly testBillIds: string[] }
  | { readonly ok: false; readonly text: string };

/** The typed bill IDs, one per line (blank lines ignored), each a test-bill ID, each once. */
export function checkBillIds(typed: string): BillSelection {
  const lines = typed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return { ok: false, text: t("internal.exports.need-bills") };
  if (lines.length > MAX_EXPORT_BILLS) {
    return { ok: false, text: tf("internal.exports.too-many", { max: MAX_EXPORT_BILLS }) };
  }
  const bad = lines.findIndex((l) => !TEST_BILL_ID_PATTERN.test(l));
  if (bad >= 0) return { ok: false, text: tf("internal.exports.bad-id", { line: bad + 1 }) };
  const seen = new Set<string>();
  for (const [i, l] of lines.entries()) {
    if (seen.has(l)) return { ok: false, text: tf("internal.exports.twice", { line: i + 1 }) };
    seen.add(l);
  }
  return { ok: true, testBillIds: lines };
}

/** An export's state as the page shows it. */
export interface ExportViewState {
  readonly exportId: string;
  readonly state: ExportState;
  readonly bills: number;
  readonly sizeBytes?: number;
  readonly partCount?: number;
  readonly sha256?: string;
  readonly expiresAt?: string;
  readonly partsServed: readonly number[];
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const whole = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

/** The answer of `GET exports/{id}`, or undefined when it is not an export. */
export function toExportView(answer: unknown): ExportViewState | undefined {
  const a = record(answer);
  if (typeof a.exportId !== "string" || !EXPORT_ID_PATTERN.test(a.exportId)) return undefined;
  if (!EXPORT_STATES.includes(a.state as ExportState)) return undefined;
  const sizeBytes = whole(a.sizeBytes);
  const partCount = whole(a.partCount);
  return {
    exportId: a.exportId,
    state: a.state as ExportState,
    bills: whole(a.bills) ?? 0,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(partCount !== undefined && partCount <= 512 ? { partCount } : {}),
    ...(typeof a.sha256 === "string" && /^[0-9a-f]{64}$/.test(a.sha256)
      ? { sha256: a.sha256 }
      : {}),
    ...(typeof a.expiresAt === "string" ? { expiresAt: a.expiresAt } : {}),
    partsServed: Array.isArray(a.partsServed)
      ? a.partsServed.filter((n): n is number => whole(n) !== undefined)
      : [],
  };
}

/** A byte size in words: "1.5 MB", "2.0 GB" (decimal units, one decimal). */
export function sizeText(bytes: number): string {
  if (bytes < 1_000_000) return tf("internal.exports.kb", { size: (bytes / 1000).toFixed(1) });
  if (bytes < 1_000_000_000) {
    return tf("internal.exports.mb", { size: (bytes / 1_000_000).toFixed(1) });
  }
  return tf("internal.exports.gb", { size: (bytes / 1_000_000_000).toFixed(1) });
}

/** The file name of part `n`, as the API names it. */
export function partFileName(n: number): string {
  return `test-set-export-part-${String(n).padStart(3, "0")}.tar`;
}
