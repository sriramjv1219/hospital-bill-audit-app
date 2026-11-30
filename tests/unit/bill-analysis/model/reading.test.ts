// Step 4: reading shapes refuse unknown fields, out-of-range values and wrong states (NFR7.4).
import {
  ExtractionRecord,
  isRestrictedField,
  RESTRICTED_FIELDS,
  SealedValue,
  StoredHeaderValue,
  UnreadLine,
} from "@/units/bill-analysis/model/reading";

const position = { page: 1, box: { x: 0.1, y: 0.1, w: 0.2, h: 0.02 } };
const value = (field: string, text: string) => ({ field, text, confidence: 0.9, position });

function record(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    extractionId: "ext_AAAAAAAAAAAAAAAAAAAAAA",
    sessionId: "ses_AAAAAAAAAAAAAAAAAAAAAA",
    fileId: "fil_AAAAAAAAAAAAAAAAAAAAAA",
    pageId: "pag_AAAAAAAAAAAAAAAAAAAAAA",
    pageNumber: 1,
    documentType: "final-bill",
    state: "read",
    readerName: "recorded-output",
    readerVersion: "1",
    legibility: 0.99,
    headerFields: [value("billNumber", "SYN-1")],
    lineRows: [{ cells: [value("description", "Synthetic line")], position }],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
    readAt: "2026-11-30T10:00:00Z",
    ...overrides,
  };
}

describe("ExtractionRecord", () => {
  it("accepts a read page with its reader", () => {
    expect(ExtractionRecord.safeParse(record()).success).toBe(true);
  });

  it("refuses an unknown field at the top level", () => {
    expect(ExtractionRecord.safeParse(record({ extra: 1 })).success).toBe(false);
  });

  it("refuses an unknown field nested in a line cell", () => {
    const lineRows = [{ cells: [{ ...value("net", "1.00"), note: "x" }], position }];
    expect(ExtractionRecord.safeParse(record({ lineRows })).success).toBe(false);
  });

  it("refuses an out-of-range confidence", () => {
    const headerFields = [{ ...value("billNumber", "SYN-1"), confidence: 1.2 }];
    expect(ExtractionRecord.safeParse(record({ headerFields })).success).toBe(false);
  });

  it("refuses more than 2,000 line rows", () => {
    const lineRows = Array.from({ length: 2001 }, () => ({ cells: [], position }));
    expect(ExtractionRecord.safeParse(record({ lineRows })).success).toBe(false);
  });

  it("refuses a state outside read, unreadable and failed", () => {
    expect(ExtractionRecord.safeParse(record({ state: "partly-read" })).success).toBe(false);
  });

  it("keeps a failure code only on a failed page, with no values (BR1.2)", () => {
    const failed = record({
      state: "failed",
      failureCode: "READ_TIMEOUT",
      headerFields: [],
      lineRows: [],
    });
    expect(ExtractionRecord.safeParse(failed).success).toBe(true);
    expect(ExtractionRecord.safeParse({ ...failed, failureCode: undefined }).success).toBe(false);
    expect(ExtractionRecord.safeParse(record({ failureCode: "INTERNAL" })).success).toBe(false);
    expect(ExtractionRecord.safeParse({ ...failed, lineRows: record().lineRows }).success).toBe(
      false,
    );
  });

  it("refuses an unreadable page that keeps values (BR1.3)", () => {
    expect(ExtractionRecord.safeParse(record({ state: "unreadable" })).success).toBe(false);
    const empty = record({ state: "unreadable", headerFields: [], lineRows: [] });
    expect(ExtractionRecord.safeParse(empty).success).toBe(true);
  });

  it("refuses a read page without its reader name and version (BR1.1)", () => {
    expect(ExtractionRecord.safeParse(record({ readerName: undefined })).success).toBe(false);
  });
});

describe("sealed values and unread lines", () => {
  const sealed = { keyId: "key_2026-11", nonce: "AAAAAAAAAAAAAAAA", ciphertext: "abc_-123" };

  it("accepts a sealed restricted header value and refuses a sealed ordinary one", () => {
    const stored = { field: "uhid", sealed, confidence: 0.9, position };
    expect(StoredHeaderValue.safeParse(stored).success).toBe(true);
    expect(StoredHeaderValue.safeParse({ ...stored, field: "billNumber" }).success).toBe(false);
  });

  it("refuses a malformed nonce or key ID", () => {
    expect(SealedValue.safeParse({ ...sealed, nonce: "short" }).success).toBe(false);
    expect(SealedValue.safeParse({ ...sealed, keyId: "2026" }).success).toBe(false);
  });

  it("lists the six restricted values (seven field names)", () => {
    expect(RESTRICTED_FIELDS).toHaveLength(7);
    expect(isRestrictedField("policyNumber")).toBe(true);
    expect(isRestrictedField("patientGender")).toBe(false);
  });

  it("allows only the three unread reasons", () => {
    expect(
      UnreadLine.safeParse({ position, reason: "non-latin-script", amountText: "1.00" }).success,
    ).toBe(true);
    expect(UnreadLine.safeParse({ position, reason: "smudged" }).success).toBe(false);
  });
});
