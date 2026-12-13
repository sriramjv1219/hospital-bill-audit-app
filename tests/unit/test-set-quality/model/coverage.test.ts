import { TestBillCoverage } from "@/contracts/server/schemas/operations";
import { coverageReport } from "@/units/test-set-quality/model/coverage";
import { billRecord, COVERAGE } from "./fixtures";

describe("coverage labels (BR1.4)", () => {
  it("accepts labels of the CoverageLabel pattern", () => {
    expect(TestBillCoverage.safeParse(COVERAGE).success).toBe(true);
    expect(TestBillCoverage.safeParse({ ...COVERAGE, indianState: "tamil-nadu" }).success).toBe(
      true,
    );
  });

  it.each(["Kerala", "tamil nadu", "-kerala", "x".repeat(65), ""])(
    "refuses the label %p",
    (label) => {
      expect(TestBillCoverage.safeParse({ ...COVERAGE, indianState: label }).success).toBe(false);
    },
  );

  it("refuses a bill type off the list", () => {
    expect(TestBillCoverage.safeParse({ ...COVERAGE, billType: "estimate" }).success).toBe(false);
  });

  it("refuses a capture quality that does not fit the format (qualityFitsFormat)", () => {
    expect(
      TestBillCoverage.safeParse({ ...COVERAGE, documentFormat: "pdf", captureQuality: "good" })
        .success,
    ).toBe(false);
    expect(
      TestBillCoverage.safeParse({
        ...COVERAGE,
        documentFormat: "photo",
        captureQuality: "digital",
      }).success,
    ).toBe(false);
    expect(
      TestBillCoverage.safeParse({ ...COVERAGE, documentFormat: "photo", captureQuality: "poor" })
        .success,
    ).toBe(true);
  });
});

describe("coverageReport (BR9.6)", () => {
  it("counts in-set bills only, against 300 and 500", () => {
    const bills = [
      billRecord(),
      billRecord({ coverage: { ...COVERAGE, indianState: "goa", hasDischargeSummary: false } }),
      billRecord({ state: "awaiting-check", source: "consented" }),
      billRecord({ state: "withdrawn", withdrawnAt: "2026-12-13T11:00:00.000Z" }),
    ];
    const report = coverageReport(bills);
    expect(report.inSet).toBe(2);
    expect(report.floor).toBe(300);
    expect(report.ceiling).toBe(500);
    expect(report.byLabel.indianState).toEqual({ goa: 1, kerala: 1 });
    expect(report.byLabel.hasDischargeSummary).toEqual({ no: 1, yes: 1 });
    expect(report.byLabel.billType).toEqual({ final: 2 });
  });

  it("counts 40 synthetic bills against the floor (S1)", () => {
    const report = coverageReport(Array.from({ length: 40 }, () => billRecord()));
    expect(report.inSet).toBe(40);
    expect(report.byLabel.documentFormat).toEqual({ pdf: 40 });
  });

  it("answers zero with empty label counts for an empty set", () => {
    const report = coverageReport([]);
    expect(report.inSet).toBe(0);
    expect(report.byLabel.indianState).toEqual({});
  });
});
