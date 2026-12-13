// Contract tests for test-set-quality's Bolt 24 additions (code-generation Step 4; CN-39 to CN-52).
import { ID_KIND_NAMES, ID_KINDS } from "@/contracts/server/ids/kinds";
import { testSetLineId } from "@/contracts/server/ids/testSetLineId";
import { ids } from "@/contracts/server/schemas/primitives";
import * as Vocabulary from "@/contracts/server/vocabulary/vocabulary";
import * as AccessLog from "@/contracts/server/vocabulary/accessLog";
import * as TestSet from "@/contracts/server/vocabulary/testSet";
import * as Common from "@/units/accuracy-runner/runner/model/common";
import { PAGE_FILE_PATTERN as RUNNER_PAGE_FILE_PATTERN } from "@/units/accuracy-runner/runner/model/billFiles";
import * as Ops from "@/contracts/server/schemas/operations";
import { ERROR_CODES, ERROR_REGISTRY } from "@/contracts/server/errors/registry";
import { errorKey, hasText } from "@/text/catalogue";
import { parseLabelledBill } from "@/units/bill-analysis";
import { labelledBillOf } from "@/scripts/synthetic-bills/testset/bill";
import { inputsFor } from "@/scripts/synthetic-bills/testset/inputs";
import { parseStrict } from "@/units/test-set-quality/model/parseStrict";
import type { TestBillId } from "@/contracts/types/ids";

const BILL = "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId;

describe("ID kinds (CN-47)", () => {
  it("keeps every prefix unique across the 24 kinds", () => {
    const prefixes = ID_KIND_NAMES.map((k) => ID_KINDS[k].prefix);
    expect(new Set(prefixes).size).toBe(ID_KIND_NAMES.length);
  });

  it("adds UploadId, ContributorConsentId and ExportId with their prefixes and URL flags", () => {
    expect(ID_KINDS.UploadId).toMatchObject({
      prefix: "upl_",
      inUrlPath: true,
      sessionScoped: false,
    });
    expect(ID_KINDS.ContributorConsentId).toMatchObject({ prefix: "ccn_", inUrlPath: false });
    expect(ID_KINDS.ExportId).toMatchObject({ prefix: "exp_", inUrlPath: true });
    expect(ID_KINDS.AccuracyRunId.inUrlPath).toBe(true);
    expect(ID_KINDS.PromotionId.inUrlPath).toBe(true);
  });

  it("derives the same LineId for the same position, of the LineId shape", () => {
    const a = testSetLineId(BILL, 2, 5);
    expect(testSetLineId(BILL, 2, 5)).toBe(a);
    expect(ids.LineId.safeParse(a).success).toBe(true);
  });

  it("derives a different LineId for each position and each bill", () => {
    const seen = new Set<string>();
    for (let p = 1; p <= 5; p += 1)
      for (let l = 1; l <= 40; l += 1) seen.add(testSetLineId(BILL, p, l));
    expect(seen.size).toBe(200);
    expect(testSetLineId("tbl_BBBBBBBBBBBBBBBBBBBBBB" as TestBillId, 2, 5)).not.toBe(
      testSetLineId(BILL, 2, 5),
    );
    // "1|23" and "12|3" must not collide.
    expect(testSetLineId(BILL, 1, 23)).not.toBe(testSetLineId(BILL, 12, 3));
  });

  it("refuses a page or line below 1", () => {
    expect(() => testSetLineId(BILL, 0, 1)).toThrow(RangeError);
    expect(() => testSetLineId(BILL, 1, 0)).toThrow(RangeError);
  });
});

describe("the access-log lists moved to accessLog.ts (Q6, CN-42)", () => {
  it("re-exports the identical lists through vocabulary.ts", () => {
    expect(Vocabulary.ACCESS_LOG_ACTIONS).toBe(AccessLog.ACCESS_LOG_ACTIONS);
    expect(Vocabulary.ACCESS_LOG_TARGET_TYPES).toBe(AccessLog.ACCESS_LOG_TARGET_TYPES);
  });

  it("adds the download action and four target types", () => {
    expect(AccessLog.ACCESS_LOG_ACTIONS).toContain("download");
    for (const t of ["export", "promotion", "consent", "residency-decision"]) {
      expect(AccessLog.ACCESS_LOG_TARGET_TYPES).toContain(t);
    }
  });
});

describe("testSet.ts drift against accuracy-runner (Q8)", () => {
  it("has the runner's bill formats", () => {
    expect(TestSet.TEST_BILL_FORMATS).toEqual(Common.BILL_FORMATS);
  });

  it("has the runner's capture qualities", () => {
    expect(TestSet.CAPTURE_QUALITIES).toEqual(Common.CAPTURE_QUALITIES);
  });

  it("agrees with the runner's qualityFitsFormat for every pair", () => {
    for (const f of Common.BILL_FORMATS) {
      for (const q of Common.CAPTURE_QUALITIES) {
        expect(TestSet.qualityFitsFormat(f, q)).toBe(Common.qualityFitsFormat(f, q));
      }
    }
  });

  it("has the runner's features", () => {
    expect(TestSet.BILL_FEATURES).toEqual(Common.FEATURES);
  });

  it("has the runner's coverage-label pattern", () => {
    const probe = [
      "kerala",
      "a",
      "multi-word-label",
      "Upper",
      "-lead",
      "x".repeat(64),
      "x".repeat(65),
      "with space",
    ];
    for (const p of probe) {
      expect(TestSet.COVERAGE_LABEL_PATTERN.test(p)).toBe(
        Common.CoverageLabel.safeParse(p).success,
      );
    }
  });

  it("has the runner's page-file pattern", () => {
    expect(TestSet.PAGE_FILE_PATTERN.source).toBe(RUNNER_PAGE_FILE_PATTERN.source);
  });

  it("has the runner's cell field rule and text limit", () => {
    for (const field of ["description", "a1", "1a", "", "x".repeat(65)]) {
      expect(TestSet.CELL_FIELD_PATTERN.test(field)).toBe(
        Common.Cell.safeParse({ field, text: "" }).success,
      );
    }
    expect(
      Common.Cell.safeParse({ field: "a", text: "x".repeat(TestSet.CELL_TEXT_MAX) }).success,
    ).toBe(true);
    expect(
      Common.Cell.safeParse({ field: "a", text: "x".repeat(TestSet.CELL_TEXT_MAX + 1) }).success,
    ).toBe(false);
  });

  it("lists the sources, states, bill types and deletion kinds of entities.md", () => {
    expect(TestSet.TEST_BILL_SOURCES).toEqual(["consented", "synthetic", "beta"]);
    expect(TestSet.TEST_BILL_STATES).toEqual([
      "awaiting-redaction",
      "awaiting-check",
      "in-set",
      "withdrawn",
    ]);
    expect(TestSet.BILL_TYPES).toEqual(["itemised", "summary", "interim", "final"]);
    expect(TestSet.DELETION_EVENT_KINDS).toContain("identifier-found");
    expect(TestSet.SHORTFALLS).toContain("precision");
  });
});

describe("strict schemas of C14 (CN-39)", () => {
  const coverage = {
    documentFormat: "pdf",
    captureQuality: "digital",
    indianState: "kerala",
    hospitalType: "private",
    procedureType: "appendectomy",
    billType: "final",
    hasDischargeSummary: true,
  };

  it("refuses an unknown field with UNLISTED_FIELD", () => {
    const answer = parseStrict(Ops.RegisterTestBillInput, {
      staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      source: "synthetic",
      testBillId: BILL,
      coverage,
      answerKey: { fingerprint: "a".repeat(64), generatorVersion: "1.0.0" },
      phone: "x",
    });
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("UNLISTED_FIELD");
  });

  it("refuses an unknown schema version with SCHEMA_VERSION_UNKNOWN", () => {
    const answer = parseStrict(Ops.SubmitLabelsInput, {
      staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      testBillId: BILL,
      labels: { schemaVersion: 2, labelledBill: {}, pageLines: [], issueLabels: [] },
    });
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("SCHEMA_VERSION_UNKNOWN");
  });

  it("refuses a public-post source (S3, AC9.1.1)", () => {
    const answer = parseStrict(Ops.RegisterTestBillInput, {
      staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      source: "public-post",
      coverage,
    });
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a photo with digital quality and a reference code with a symbol", () => {
    expect(Ops.TestBillCoverage.safeParse({ ...coverage, documentFormat: "photo" }).success).toBe(
      false,
    );
    expect(Ops.ReferenceCode.safeParse("AB12-34").success).toBe(false);
    expect(Ops.ReferenceCode.safeParse("AB1234").success).toBe(true);
  });

  it("ties an upload's chunk count to its size", () => {
    const base = {
      staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      testBillId: BILL,
      pageNumber: 1,
      format: "png",
      totalBytes: 4 * 1024 * 1024 + 1,
    };
    expect(Ops.CreateUploadInput.safeParse({ ...base, chunkCount: 2 }).success).toBe(true);
    expect(Ops.CreateUploadInput.safeParse({ ...base, chunkCount: 1 }).success).toBe(false);
  });
});

describe("parseLabelledBill (Q7, CN-51)", () => {
  it("accepts the synthetic generator's LabelledBill", () => {
    const made = labelledBillOf(inputsFor(24, 0));
    expect(parseLabelledBill(made.labelledBill).ok).toBe(true);
  });

  it("refuses a bill line with no lineId, naming VALIDATION_FAILED", () => {
    const made = labelledBillOf(inputsFor(24, 0));
    const bill = structuredClone(made.labelledBill) as {
      billDocuments: { lines: { lineId?: string }[] }[];
    };
    delete bill.billDocuments[0]!.lines[0]!.lineId;
    const answer = parseLabelledBill(bill);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses an unknown schema version with SCHEMA_VERSION_UNKNOWN", () => {
    const made = labelledBillOf(inputsFor(24, 0));
    const answer = parseLabelledBill({ ...made.labelledBill, schemaVersion: 9 });
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("SCHEMA_VERSION_UNKNOWN");
  });
});

describe("the new error codes", () => {
  const added = [
    "REAL_BILLS_NOT_ALLOWED",
    "BETA_OFF",
    "SAME_PERSON",
    "LABELS_COMPLETE",
    "LABELS_INCOMPLETE",
    "ALREADY_RECONCILED",
    "ALREADY_IN_FORCE",
  ] as const;

  it("are in the registry, each with a catalogue text", () => {
    for (const code of added) {
      expect(ERROR_CODES).toContain(code);
      expect(hasText(errorKey(code))).toBe(true);
    }
  });

  it("answer 409 when they reach a browser; BETA_OFF never does", () => {
    for (const code of added) {
      const def: { browserCode?: string; handling?: string; httpStatus?: unknown } =
        ERROR_REGISTRY[code];
      if (code === "BETA_OFF") {
        expect(def.browserCode).toBeUndefined();
        expect(def.handling).toBeTruthy();
      } else {
        expect(def.browserCode).toBe(code);
        expect(def.httpStatus).toEqual({ default: 409 });
      }
    }
  });
});
