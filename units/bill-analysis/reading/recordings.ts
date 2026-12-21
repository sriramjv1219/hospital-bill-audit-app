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

/**
 * SHA-256 of the one-page part document-intake's renderer cuts from the readable fixture: the page
 * bill-analysis reads since the unit became the container's default (document-intake
 * code-generation Step 50). tests/renderer/document-intake/recordingKeys.test.ts checks it.
 */
export const READABLE_PART_SHA256 =
  "358c36b9c3bec352b31914d1edd5ec1ac206c05b468b34dfa7d443f57e278dcd";

/** SHA-256 of the one-page part cut from the fixture marked to fail (Step 50). */
export const FAILING_PART_SHA256 =
  "36f79afa5f9a7a5739bfbeb2cb51cacf01ada18053a9a6e9c7a445e3f2e67a94";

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

/**
 * The printed page numbers of the synthetic 7-page bill sent without page 3, in file order: the
 * Bolt 29 demo of document-intake (code-generation Step 50), made by
 * `textPdf(6, { order: MISSING_PAGE_BILL_PRINTED, total: 7 })` in
 * scripts/document-intake/make-fixtures.ts.
 */
export const MISSING_PAGE_BILL_PRINTED = [1, 2, 4, 5, 6, 7] as const;

/**
 * SHA-256 of each one-page part document-intake's renderer cuts from that bill, in file order;
 * tests/renderer/document-intake/recordingKeys.test.ts checks them.
 */
export const MISSING_PAGE_BILL_PART_SHA256: readonly string[] = [
  "4b1e08d9c07f5631850bbcd1d72aaac7fff546a27868d2bb31329be363016778",
  "281256968a4131169229ae790846b867fa1954a89828b9ba3f35d0763e8baa2b",
  "ec23ef30ff3d368b2afe9711d9d4e0e4975efb7b719b5ea525984af9bb4e35b0",
  "3d57e5a54adb97db4658dad53a9b1fd9bf69ddaca3151a29e59867d0534d3262",
  "f4149526483e41d61d09856d2af732f46fbe1351ac2d5bc67bd9516ef6a3a001",
  "c5a5585219bda405e525a9ff73355475dbe701e521a6d269669e6e0b6517b8ce",
];

/** A made-up reading of one page of that bill: its printed "PAGE n OF 7" and one line. */
function missingPageBillReading(printed: number): PageReading {
  return PageReadingSchema.parse({
    readerName: "recorded-output",
    readerVersion: "1",
    pageNumber: 1,
    pageOfPage: { current: printed, total: 7 },
    legibility: 0.99,
    headerFields:
      printed === 1 ? [value("hospitalName", "Sample Care Hospital (synthetic)", 1)] : [],
    lineItems: [
      line(4, [
        ["description", `Synthetic charge, page ${printed}`],
        ["net", "100.00"],
      ]),
    ],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
    ...(printed === 1 ? { printedTitle: "FINAL BILL" } : {}),
    contentFound: true,
  });
}

/** What the recorded-output adapter answers for a page, by its SHA-256. */
export type Recording =
  { readonly kind: "reading"; readonly reading: PageReading } | { readonly kind: "rejected" };

/** The recorded-output adapter's answers by page SHA-256; deep-frozen, synthetic only (BR9.3, BR10.3). */
export const RECORDINGS: Readonly<Record<string, Recording>> = deepFreeze({
  [READABLE_FIXTURE_SHA256]: { kind: "reading", reading: READABLE_FIXTURE_READING },
  [FAILING_FIXTURE_SHA256]: { kind: "rejected" },
  // The same two fixtures as document-intake cuts them (Step 50): the same recordings, re-keyed.
  // The cut page's reading also says what the CN-DI1 reader says of this page, that it shows
  // hospital content, so document-intake does not flag it as not a hospital document (BR6.5).
  [READABLE_PART_SHA256]: {
    kind: "reading",
    reading: { ...READABLE_FIXTURE_READING, contentFound: true },
  },
  [FAILING_PART_SHA256]: { kind: "rejected" },
  ...Object.fromEntries(
    MISSING_PAGE_BILL_PART_SHA256.map((digest, i) => [
      digest,
      { kind: "reading", reading: missingPageBillReading(MISSING_PAGE_BILL_PRINTED[i]) },
    ]),
  ),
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
