// Step 16: the bill-model shapes (entities.md Part 2), the snapshot content shapes and the fixture
// snapshot. Every value is invented for software tests.
import { newId } from "@/contracts/server/ids/newId";
import { RuleSnapshot } from "@/contracts/server/schemas/shapes";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { DEFAULT_ANALYSIS_SETTINGS } from "@/units/bill-analysis/model/settings";
import { CHECK_IDS } from "@/units/bill-analysis/checks/checkIds";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import {
  BillDocument,
  BillLine,
  BillModel,
  BillTotals,
  CaseField,
  CaseRecord,
  CATEGORIES,
  Category,
  ClinicalSummary,
  ConsistencyIssueRecord,
  DrugIdentity,
  ImplantDetails,
  ImplantEvidence,
  LineCorrection,
  PackageTerms,
  PaymentReceipt,
  UnreadLineRecord,
} from "@/units/bill-analysis/model/billModel";
import {
  CatalogueEntryAsRead,
  readSnapshotContent,
} from "@/units/bill-analysis/model/snapshotContent";

const position = { page: 1, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.02 } };
const value = (v: unknown, printed = "x") => ({
  value: v,
  printed,
  confidence: 0.9,
  confirmed: false,
});
const caseId = newId("CaseId");
const sessionId = newId("SessionId");
const fileId = newId("FileId");
const billDocumentId = newId("BillDocumentId");
const lineId = newId("LineId");

const totals = { sectionSubtotals: [], pageCarryForwards: [] };
const caseRecord = {
  caseId,
  sessionId,
  hospitalName: {
    value: "Sample Care Hospital (synthetic)",
    confidence: 0.9,
    source: "read",
    confirmed: false,
  },
  detailsConfirmed: false,
  billStageMismatch: false,
  unassessedAmount: 0,
  ruleLibraryVersion: "fixture-1",
  referenceDataVersions: { catalogue: "fixture-1" },
  builtAt: "2026-11-30T10:00:00Z",
};
const document = {
  billDocumentId,
  caseId,
  documentKey: "final-bill|SYN-1",
  documentType: "final-bill",
  fileIds: [fileId],
  role: "primary-hospital",
  isSummaryBill: false,
  checked: true,
  inCaseTotal: true,
  unassessedAmount: 0,
  totalBasis: "net",
  totals,
};
const line = {
  lineId,
  caseId,
  billDocumentId,
  lineKey: "SYN-1|p1|9:30",
  order: 0,
  sourceFileId: fileId,
  sourcePage: 1,
  sourcePosition: position,
  lineKind: "charge",
  originalDescription: "Room charges, general ward",
  descriptionConfidence: 0.95,
  descriptionConfirmed: false,
  matchStatus: "code",
  category: "Room & Boarding",
  netAmount: value(750_000, "7,500.00"),
  confidence: 0.95,
  toConfirm: false,
  confirmed: false,
  correctedByUser: false,
};
const model = {
  schemaVersion: 1,
  kind: "bill-model",
  case: caseRecord,
  billDocuments: [document],
  lines: [line],
  unreadLines: [],
  paymentReceipts: [],
  implantEvidence: [],
  consistencyIssues: [],
  lineCorrections: [],
  settings: DEFAULT_ANALYSIS_SETTINGS,
};

describe("bill-model shapes", () => {
  it("accepts a minimal well-formed model", () => {
    expect(BillModel.safeParse(model).success).toBe(true);
  });

  it.each([
    ["CaseRecord", CaseRecord, caseRecord],
    ["CaseField", CaseField, caseRecord.hospitalName],
    ["BillDocument", BillDocument, document],
    ["BillTotals", BillTotals, totals],
    ["BillLine", BillLine, line],
    ["BillModel", BillModel, model],
    [
      "UnreadLineRecord",
      UnreadLineRecord,
      { fileId, sourcePage: 1, position, reason: "illegible" },
    ],
    ["DrugIdentity", DrugIdentity, { genericName: "paracetamol" }],
    ["ImplantDetails", ImplantDetails, { deviceKind: "coronary-stent" }],
    [
      "PaymentReceipt",
      PaymentReceipt,
      { caseId, fileId, position, amount: value(2_000_000), kind: "payment" },
    ],
    [
      "PackageTerms",
      PackageTerms,
      {
        caseId,
        sourceDocument: "estimate",
        sourceFileId: fileId,
        priceKind: "estimate-range",
        inclusions: [],
        exclusions: [],
      },
    ],
    ["ImplantEvidence", ImplantEvidence, { caseId, fileId, position, kind: "sticker" }],
    [
      "LineCorrection",
      LineCorrection,
      {
        correctionId: newId("CorrectionId"),
        lineId,
        lineKey: "k",
        field: "netAmount",
        oldValue: "1.00",
        newValue: "2.00",
        kind: "correction",
        correctedAt: "2026-11-30T10:00:00Z",
      },
    ],
    [
      "ConsistencyIssueRecord",
      ConsistencyIssueRecord,
      {
        issueId: "duplicate-page:a",
        caseId,
        kind: "duplicate-page",
        fileIds: [],
        lineIds: [],
        fields: [],
        resolved: false,
      },
    ],
  ] as const)("%s refuses an unknown field", (_name, schema, valid) => {
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, patientName: "x" }).success).toBe(false);
  });

  it("refuses unknown fields nested inside values, cases and documents", () => {
    const nestedValue = { ...line, netAmount: { ...line.netAmount, extra: 1 } };
    expect(BillLine.safeParse(nestedValue).success).toBe(false);
    const nestedField = { ...caseRecord, hospitalName: { ...caseRecord.hospitalName, uhid: "x" } };
    expect(CaseRecord.safeParse(nestedField).success).toBe(false);
    const nestedTotals = { ...document, totals: { ...totals, extra: [] } };
    expect(BillDocument.safeParse(nestedTotals).success).toBe(false);
    const nestedModel = { ...model, case: { ...caseRecord, patientAge: 34 } };
    expect(BillModel.safeParse(nestedModel).success).toBe(false);
  });

  it("keeps money in whole paise with the field's sign policy", () => {
    expect(BillLine.safeParse({ ...line, netAmount: value(-11_000) }).success).toBe(true);
    expect(BillLine.safeParse({ ...line, grossAmount: value(-11_000) }).success).toBe(false);
    expect(BillLine.safeParse({ ...line, netAmount: value(10.5) }).success).toBe(false);
    const roundOff = { ...totals, roundOff: value(-40) };
    expect(BillTotals.safeParse(roundOff).success).toBe(true);
    expect(BillTotals.safeParse({ ...totals, discounts: value(-40) }).success).toBe(false);
  });

  it("refuses an exact age, out-of-range confidence and a wrong category", () => {
    expect(CaseRecord.safeParse({ ...caseRecord, patientAgeBand: "30-39" }).success).toBe(true);
    expect(CaseRecord.safeParse({ ...caseRecord, patientAgeBand: "34" }).success).toBe(false);
    expect(BillLine.safeParse({ ...line, confidence: 1.2 }).success).toBe(false);
    expect(BillLine.safeParse({ ...line, category: "Food" }).success).toBe(false);
  });

  it("keeps lineKeys and lineIds unique, lines inside a document and one primary bill", () => {
    const twice = { ...model, lines: [line, { ...line, lineId: newId("LineId") }] };
    expect(BillModel.safeParse(twice).success).toBe(false);
    const orphan = { ...model, lines: [{ ...line, billDocumentId: newId("BillDocumentId") }] };
    expect(BillModel.safeParse(orphan).success).toBe(false);
    const second = { ...document, billDocumentId: newId("BillDocumentId") };
    expect(BillModel.safeParse({ ...model, billDocuments: [document, second] }).success).toBe(
      false,
    );
  });

  it("has exactly the 21 standard categories", () => {
    expect(CATEGORIES).toHaveLength(21);
    expect(new Set(CATEGORIES).size).toBe(21);
    expect(Category.safeParse("Other").success).toBe(true);
    expect(ClinicalSummary.shape.signaturesPresent.options).toEqual(["yes", "no", "not-reported"]);
  });
});

describe("snapshot content", () => {
  it("the fixture snapshot passes its own schemas and is frozen", () => {
    expect(RuleSnapshot.safeParse(FIXTURE_SNAPSHOT).success).toBe(true);
    const content = readSnapshotContent(FIXTURE_SNAPSHOT);
    expect(content.ok).toBe(true);
    if (!content.ok) return;
    expect(content.value.catalogue.entries.length).toBeGreaterThan(15);
    expect(content.value.referenceItems?.categories).toEqual([...CATEGORIES]);
    expect(content.value.settings.calculationTolerancePaise).toBe(100);
    expect(content.value.settings.maxConsultantVisitsPerDay).toBe(1);
    expect(Object.isFrozen(FIXTURE_SNAPSHOT.catalogue)).toBe(true);
  });

  it("the fixture snapshot holds a state for each of the 33 checks, shadow ones in shadow", () => {
    expect(FIXTURE_SNAPSHOT.checks.map((c) => c.checkId)).toEqual(CHECK_IDS);
    const shadow = FIXTURE_SNAPSHOT.checks
      .filter((c) => c.state === "shadow")
      .map((c) => c.checkId);
    expect(shadow).toHaveLength(7);
    expect(shadow).toContain("chk_cln-01");
    expect(FIXTURE_SNAPSHOT.checks.some((c) => c.state === "off")).toBe(false);
  });

  it("every fixture entry id is unique and its codes name the synthetic hospital", () => {
    const content = readSnapshotContent(FIXTURE_SNAPSHOT);
    if (!content.ok) throw new Error("fixture unreadable");
    const ids = content.value.catalogue.entries.map((e) => e.entryId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of content.value.catalogue.entries) {
      for (const code of e.hospitalCodes) expect(code.hospital).toMatch(/synthetic/);
    }
  });

  it("reads an unpublished catalogue as empty with the starting settings", () => {
    const content = readSnapshotContent(STUB_RULE_SNAPSHOT);
    expect(content.ok).toBe(true);
    if (!content.ok) return;
    expect(content.value.catalogue.entries).toEqual([]);
    expect(content.value.referenceItems).toBeUndefined();
    expect(content.value.settings.lowConfidenceNumbers).toBe(0.85);
  });

  it("refuses a malformed catalogue or reference list rather than guessing", () => {
    const badCatalogue = { ...FIXTURE_SNAPSHOT, catalogue: { schemaVersion: 1, entries: [{}] } };
    expect(readSnapshotContent(badCatalogue as never)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const badItems = { ...FIXTURE_SNAPSHOT, referenceItems: { schemaVersion: 2 } };
    expect(readSnapshotContent(badItems as never)).toMatchObject({ ok: false });
  });

  it("a catalogue entry refuses unknown fields and a category outside the 21", () => {
    const base = {
      entryId: "x",
      name: "X",
      aliases: [],
      hospitalCodes: [],
      category: "Other",
      kind: "other",
    };
    expect(CatalogueEntryAsRead.safeParse(base).success).toBe(true);
    expect(CatalogueEntryAsRead.safeParse({ ...base, price: 1 }).success).toBe(false);
    expect(CatalogueEntryAsRead.safeParse({ ...base, category: "Misc" }).success).toBe(false);
    expect(CatalogueEntryAsRead.safeParse({ ...base, entryId: "bad id" }).success).toBe(false);
  });
});
