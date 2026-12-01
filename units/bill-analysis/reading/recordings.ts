import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { PageReading, Position } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { PageReading as PageReadingSchema } from "@/contracts/server/schemas/shapes";
import { deepFreeze } from "@/contracts/standins/operation";

/*
 * Recordings for the recorded-output adapter (C3), keyed by the SHA-256 of the page bytes.
 * Built in: the two walking-skeleton fixtures in tests/fixtures/synthetic/ (moved here from the
 * contracts stand-ins in bill-analysis Bolt 2). The generated synthetic set
 * (scripts/synthetic-bills) is loaded with `recordingsFromFile`. Every value is made up for
 * software tests; none comes from a real bill (team.md Testing Posture). A test checks these
 * keys against the fixture files so they cannot drift.
 */

/** SHA-256 of tests/fixtures/synthetic/skeleton-bill.pdf (the readable fixture). */
export const READABLE_FIXTURE_SHA256 =
  "209f26f8fd42395cad5d7b9df2df3e89e12e8cd55b6e683bfc798cce750eda3a";

/** SHA-256 of tests/fixtures/synthetic/skeleton-bill-fail.pdf (the fixture marked to fail). */
export const FAILING_FIXTURE_SHA256 =
  "83f155093e2c8dd7b04c208e043aa8f280d502519fa05c012586aed81ecd138c";

function at(row: number, x = 0.08, w = 0.6): Position {
  return { page: 1, box: { x, y: 0.06 + row * 0.02, w, h: 0.018 } };
}

function value(field: string, text: string, row: number, x?: number, w?: number) {
  return { field, text, confidence: 0.98, position: at(row, x, w) };
}

function line(row: number, cells: [string, string][]) {
  return {
    cells: cells.map(([field, text], i) => value(field, text, row, 0.08 + i * 0.15, 0.14)),
    position: at(row, 0.08, 0.84),
  };
}

/** The fixed synthetic reading of the readable fixture, with one reversal line (BR2.4). */
const READABLE_FIXTURE_READING: PageReading = PageReadingSchema.parse({
  readerName: "recorded-output",
  readerVersion: "1",
  pageNumber: 1,
  pageOfPage: { current: 1, total: 1 },
  legibility: 0.99,
  headerFields: [
    value("hospitalName", "Sample Care Hospital (synthetic)", 1),
    value("hospitalCity", "Bengaluru", 1, 0.5, 0.2),
    value("billNumber", "SYN-0001", 2),
    value("admissionDate", "2026-11-01", 2, 0.35, 0.15),
    value("dischargeDate", "2026-11-04", 2, 0.6, 0.15),
  ],
  lineItems: [
    line(4, [
      ["description", "Room charges, general ward"],
      ["quantity", "3"],
      ["rate", "2,500.00"],
      ["net", "7,500.00"],
    ]),
    line(5, [
      ["description", "Pharmacy, synthetic tablets"],
      ["quantity", "10"],
      ["rate", "2.00"],
      ["net", "20.00"],
    ]),
    line(6, [
      ["description", "Pharmacy return (reversal)"],
      ["net", "-450.00"],
    ]),
    line(7, [
      ["description", "Consultation fee"],
      ["quantity", "1"],
      ["rate", "1,200.00"],
      ["net", "1,200.00"],
    ]),
  ],
  totals: [value("patientPayable", "8,270.00", 9, 0.6, 0.2)],
  dischargeSummaryFields: [],
  unreadLines: [],
});

/** What the recorded-output adapter answers for a page, by its SHA-256. */
export type Recording =
  { readonly kind: "reading"; readonly reading: PageReading } | { readonly kind: "rejected" };

/** The recorded-output adapter's answers by page SHA-256; deep-frozen, synthetic only (BR9.3, BR10.3). */
export const RECORDINGS: Readonly<Record<string, Recording>> = deepFreeze({
  [READABLE_FIXTURE_SHA256]: { kind: "reading", reading: READABLE_FIXTURE_READING },
  [FAILING_FIXTURE_SHA256]: { kind: "rejected" },
});

/**
 * Turns a generated recordings file (`{ schemaVersion: 1, recordings: { sha256: { id, reading } } }`)
 * into adapter recordings; every reading is checked against the strict PageReading schema.
 */
export function recordingsFromFile(doc: unknown): Result<Record<string, Recording>> {
  const file = doc as { schemaVersion?: unknown; recordings?: unknown };
  if (typeof file !== "object" || file === null || file.schemaVersion !== 1) {
    return fail("SCHEMA_VERSION_UNKNOWN", "recordings file version is not known");
  }
  if (typeof file.recordings !== "object" || file.recordings === null) {
    return fail("VALIDATION_FAILED", "recordings file has no recordings");
  }
  const out: Record<string, Recording> = {};
  for (const [sha256, entry] of Object.entries(file.recordings as Record<string, unknown>)) {
    if (!/^[0-9a-f]{64}$/.test(sha256))
      return fail("VALIDATION_FAILED", "recording key is not a SHA-256");
    const reading = PageReadingSchema.safeParse((entry as { reading?: unknown })?.reading);
    if (!reading.success)
      return fail("VALIDATION_FAILED", "a recording does not match PageReading");
    out[sha256] = { kind: "reading", reading: reading.data };
  }
  return ok(deepFreeze(out));
}
