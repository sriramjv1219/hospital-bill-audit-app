// Step 22: the check shapes and the 33 definitions (entities.md Part 3; NFR7.4, NFR17.1). Every
// shape refuses an unknown field; every could-not-run reason is from the fixed list; no result
// field can carry free text from a bill.
import { newId } from "@/contracts/server/ids/newId";
import {
  CHECK_REASONS_NOT_RUN,
  CheckOutcome,
  CheckResult,
  LineRef,
  REFERENCE_LISTS,
  ReferenceUsed,
} from "@/contracts/server/schemas/shapes";
import { CHECK_CODES } from "@/units/bill-analysis/checks/checkIds";
import { CHECK_DEFINITIONS, definitionOf } from "@/units/bill-analysis/checks/definitions";
import {
  CheckDefinitionInCode,
  CheckOutcomeRecord,
  CheckRunRecord,
  LabelledBill,
} from "@/units/bill-analysis/model/checks";
import { REASONS_NOT_RUN } from "@/units/bill-analysis/telemetry/labels";

const position = { page: 1, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } };
const lineRef = () => ({
  lineId: newId("LineId"),
  billDocumentId: newId("BillDocumentId"),
  page: 1,
  position,
});
const result = (extra: Record<string, unknown> = {}) => ({
  resultKey: `CAL-01:${"a".repeat(32)}`,
  kind: "finding",
  suggestedClass: "likely-error",
  confidence: "high",
  whoToAsk: "ask-the-hospital",
  lineRefs: [lineRef()],
  documentRefs: [newId("FileId")],
  billed: 12_000,
  expected: 10_000,
  difference: 2_000,
  affectedAmount: 2_000,
  facts: { comparison: "quantity-times-rate", days: "2026-11-01,2026-11-02" },
  ...extra,
});
const outcome = (extra: Record<string, unknown> = {}) => ({
  checkId: "chk_cal-01",
  outcome: "finding",
  stateAtRun: "live",
  results: [result()],
  ...extra,
});
const run = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  kind: "check-run",
  checkRunId: newId("CheckRunId"),
  sessionId: newId("SessionId"),
  runNumber: 1,
  purpose: "full",
  ruleLibraryVersion: "fixture-1",
  referenceDataVersions: { catalogue: "fixture-1" },
  inputDigest: "0".repeat(64),
  startedAt: "2026-12-01T10:00:00Z",
  completedAt: "2026-12-01T10:00:01Z",
  outcomes: [outcome()],
  ...extra,
});

describe("check result shapes (contracts CN-8, CN-12)", () => {
  it("accepts a well-formed result, line reference and reference", () => {
    expect(CheckResult.safeParse(result()).success).toBe(true);
    expect(LineRef.safeParse(lineRef()).success).toBe(true);
    expect(
      ReferenceUsed.safeParse({
        list: "nppa-ceiling",
        version: "fixture-1",
        itemKey: "nppa-paracetamol-500-tab",
        value: 202,
      }).success,
    ).toBe(true);
  });

  it("refuses unknown fields at the top level and nested", () => {
    expect(CheckResult.safeParse(result({ note: "x" })).success).toBe(false);
    expect(CheckResult.safeParse(result({ lineRefs: [{ ...lineRef(), text: "x" }] })).success).toBe(
      false,
    );
    expect(
      CheckResult.safeParse(
        result({ reference: { list: "printed-mrp", version: "as-printed", why: "x" } }),
      ).success,
    ).toBe(false);
    expect(CheckOutcome.safeParse(outcome({ extra: 1 })).success).toBe(false);
  });

  it("has no field that can hold free text from a bill (NFR17.1)", () => {
    // Facts hold numbers, dates, instants and keys only: no space, no letters outside a key.
    for (const value of ["Paracetamol tablet", "Dr. A", "₹ 1,200", "a<b>"]) {
      expect(CheckResult.safeParse(result({ facts: { x: value } })).success).toBe(false);
    }
    expect(CheckResult.safeParse(result({ facts: { "bad name": "1" } })).success).toBe(false);
    expect(CheckResult.safeParse(result({ settlingDocument: "Implant invoice" })).success).toBe(
      false,
    );
    expect(CheckResult.safeParse(result({ resultKey: "CAL-01:line one" })).success).toBe(false);
    const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`f${i}`, "1"]));
    expect(CheckResult.safeParse(result({ facts: tooMany })).success).toBe(false);
    // The text fields of the shape are exactly the enums and keys listed above.
    expect(Object.keys(CheckResult.shape).sort()).toEqual(
      [
        "affectedAmount",
        "billed",
        "confidence",
        "difference",
        "documentRefs",
        "expected",
        "facts",
        "kind",
        "lineRefs",
        // Line ID to paise only (change note CN-20): no text.
        "lineShares",
        "reference",
        "resultKey",
        "settlingDocument",
        "suggestedClass",
        "whoToAsk",
      ].sort(),
    );
  });

  it("allows only the reference lists BR6.12 names", () => {
    expect([...REFERENCE_LISTS].sort()).toEqual([
      "irdai-lists",
      "nppa-ceiling",
      "nppa-device-cap",
      "package-terms",
      "printed-mrp",
      "receipt",
    ]);
    for (const list of ["cghs", "pm-jay", "internal-benchmark"]) {
      expect(ReferenceUsed.safeParse({ list, version: "1" }).success).toBe(false);
    }
  });

  it("keeps money whole, non-negative where required and signed for billed and expected", () => {
    expect(CheckResult.safeParse(result({ affectedAmount: -1 })).success).toBe(false);
    expect(CheckResult.safeParse(result({ difference: -1 })).success).toBe(false);
    expect(CheckResult.safeParse(result({ affectedAmount: 1.5 })).success).toBe(false);
    expect(CheckResult.safeParse(result({ billed: -500, expected: -300 })).success).toBe(true);
  });
});

describe("stored outcomes and runs (entities.md CheckOutcome, CheckRun)", () => {
  it("takes every could-not-run reason from the fixed list (BR6.4)", () => {
    expect(REASONS_NOT_RUN).toBe(CHECK_REASONS_NOT_RUN);
    for (const reason of CHECK_REASONS_NOT_RUN) {
      expect(
        CheckOutcomeRecord.safeParse(
          outcome({ outcome: "could-not-run", reasonNotRun: reason, results: [] }),
        ).success,
      ).toBe(true);
    }
    expect(
      CheckOutcomeRecord.safeParse(
        outcome({ outcome: "could-not-run", reasonNotRun: "too-hard", results: [] }),
      ).success,
    ).toBe(false);
  });

  it("requires a reason exactly when it could not run, and results exactly for a finding", () => {
    expect(
      CheckOutcomeRecord.safeParse(outcome({ outcome: "could-not-run", results: [] })).success,
    ).toBe(false);
    expect(CheckOutcomeRecord.safeParse(outcome({ reasonNotRun: "missing-data" })).success).toBe(
      false,
    );
    expect(CheckOutcomeRecord.safeParse(outcome({ results: [] })).success).toBe(false);
    expect(
      CheckOutcomeRecord.safeParse(outcome({ outcome: "no-finding", results: [] })).success,
    ).toBe(true);
    expect(
      CheckOutcomeRecord.safeParse(
        outcome({ outcome: "no-finding", missingInput: "bill", results: [] }),
      ).success,
    ).toBe(false);
    const { stateAtRun: _state, ...noState } = outcome();
    void _state;
    expect(CheckOutcomeRecord.safeParse(noState).success).toBe(false);
  });

  it("stores a run with outcomes sorted by check ID and results by key, each once", () => {
    expect(CheckRunRecord.safeParse(run()).success).toBe(true);
    const second = outcome({ checkId: "chk_cal-02" });
    expect(CheckRunRecord.safeParse(run({ outcomes: [second, outcome()] })).success).toBe(false);
    expect(CheckRunRecord.safeParse(run({ outcomes: [outcome(), outcome()] })).success).toBe(false);
    const keys = [`CAL-01:${"b".repeat(32)}`, `CAL-01:${"a".repeat(32)}`];
    const unsorted = outcome({ results: keys.map((k) => result({ resultKey: k })) });
    expect(CheckRunRecord.safeParse(run({ outcomes: [unsorted] })).success).toBe(false);
    expect(CheckRunRecord.safeParse(run({ purpose: "partial" })).success).toBe(false);
    expect(CheckRunRecord.safeParse(run({ runNumber: 0 })).success).toBe(false);
    expect(CheckRunRecord.safeParse(run({ extra: true })).success).toBe(false);
  });

  it("reads only labelled bill version 1, and refuses unknown fields in it", () => {
    const base = {
      schemaVersion: 1,
      testBillId: newId("TestBillId"),
      case: { detailsConfirmed: true, billStageMismatch: false, unassessedAmount: 0 },
      billDocuments: [
        {
          billDocumentId: newId("BillDocumentId"),
          documentKey: "final",
          documentType: "final-bill",
          fileIds: [newId("FileId")],
          role: "primary-hospital",
          isSummaryBill: false,
          checked: true,
          inCaseTotal: true,
          unassessedAmount: 0,
          totalBasis: "none",
          totals: { sectionSubtotals: [], pageCarryForwards: [] },
          lines: [],
        },
      ],
      paymentReceipts: [],
      implantEvidence: [],
    };
    expect(LabelledBill.safeParse(base).success).toBe(true);
    expect(LabelledBill.safeParse({ ...base, schemaVersion: 2 }).success).toBe(false);
    expect(LabelledBill.safeParse({ ...base, sessionId: newId("SessionId") }).success).toBe(false);
    expect(
      LabelledBill.safeParse({
        ...base,
        case: {
          ...base.case,
          admissionDate: { value: "2026-11-01", confidence: 1, source: "read", confirmed: false },
        },
      }).success,
    ).toBe(false); // every case field confirmed
  });
});

describe("the 33 definitions (entities.md CheckDefinitionInCode; Q8 A)", () => {
  it("defines 33 checks with unique IDs, sorted by check ID", () => {
    expect(CHECK_DEFINITIONS).toHaveLength(33);
    const ids = CHECK_DEFINITIONS.map((d) => d.checkId);
    expect(new Set(ids).size).toBe(33);
    expect([...ids].sort()).toEqual(ids);
    expect([...CHECK_CODES].sort()).toEqual(ids);
  });

  it("has 18 launch, 8 guidance and 7 shadow checks", () => {
    const count = (wave: string) => CHECK_DEFINITIONS.filter((d) => d.wave === wave).length;
    expect([count("launch"), count("guidance"), count("shadow")]).toEqual([18, 8, 7]);
    expect(
      CHECK_DEFINITIONS.filter((d) => d.wave === "shadow")
        .map((d) => d.checkId)
        .sort(),
    ).toEqual(["CLN-01", "CON-03", "DUP-03", "DUP-04", "DUP-05", "PKG-02", "PKG-03"]);
  });

  it("gives each check its inputs, class and rules, and refuses a malformed definition", () => {
    expect(definitionOf("PKG-01").suggestedClass).toBe("per-result");
    expect(definitionOf("IMP-02").inputs).toContain("nppa-device-cap-list");
    expect(definitionOf("DOC-02").rules).toContain("BR14.3");
    expect(() => definitionOf("XXX-01" as never)).toThrow();
    expect(
      CheckDefinitionInCode.safeParse({ ...definitionOf("CAL-01"), checkId: "CAL-05" }).success,
    ).toBe(false);
    expect(CheckDefinitionInCode.safeParse({ ...definitionOf("CAL-01"), inputs: [] }).success).toBe(
      false,
    );
    expect(CheckDefinitionInCode.safeParse({ ...definitionOf("CAL-01"), why: "x" }).success).toBe(
      false,
    );
  });
});
