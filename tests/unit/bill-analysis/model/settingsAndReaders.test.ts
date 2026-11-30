// Step 4: AnalysisSettings defaults and the approved-reader entries (entities.md; NFR19.1).
import {
  ApprovedReaderEntry,
  ApprovedReaderList,
} from "@/units/bill-analysis/model/approvedReader";
import { AnalysisSettings, DEFAULT_ANALYSIS_SETTINGS } from "@/units/bill-analysis/model/settings";

describe("AnalysisSettings", () => {
  it("starts at the agreed values (entities.md)", () => {
    expect(DEFAULT_ANALYSIS_SETTINGS).toEqual({
      lowConfidenceNumbers: 0.85,
      lowConfidenceText: 0.7,
      pageLegibilityMin: 0.4,
      calculationTolerancePaise: 100,
      priceTolerancePaise: 0,
      nearDuplicatePageShare: 0.9,
      dayConvention: "calendar-days-inclusive",
    });
    expect(Object.isFrozen(DEFAULT_ANALYSIS_SETTINGS)).toBe(true);
  });

  it("refuses an unknown setting and an out-of-range fraction", () => {
    expect(AnalysisSettings.safeParse({ guess: 1 }).success).toBe(false);
    expect(AnalysisSettings.safeParse({ pageLegibilityMin: 2 }).success).toBe(false);
    expect(AnalysisSettings.safeParse({ dayConvention: "nights" }).success).toBe(false);
  });
});

const paid = {
  name: "example-paid",
  version: "1",
  kind: "paid",
  tiers: ["reader-test"],
  agreementReference: "DPA-SYN-1",
  noTrainingTerm: "clause 4",
  zeroRetentionTerm: "clause 5",
  region: "in-south",
};

describe("approved-reader entries", () => {
  it("accepts a paid entry with every term", () => {
    expect(ApprovedReaderEntry.safeParse(paid).success).toBe(true);
  });

  it.each(["agreementReference", "noTrainingTerm", "zeroRetentionTerm", "region"])(
    "refuses a paid entry without %s",
    (term) => {
      const entry: Record<string, unknown> = { ...paid };
      delete entry[term];
      expect(ApprovedReaderEntry.safeParse(entry).success).toBe(false);
    },
  );

  it("refuses an unknown kind, an empty tier list and an unknown tier", () => {
    expect(ApprovedReaderEntry.safeParse({ ...paid, kind: "cloud" }).success).toBe(false);
    expect(ApprovedReaderEntry.safeParse({ ...paid, tiers: [] }).success).toBe(false);
    expect(ApprovedReaderEntry.safeParse({ ...paid, tiers: ["anywhere"] }).success).toBe(false);
  });

  it("refuses a recorded reader outside the code tests and a reader listed twice", () => {
    const recorded = {
      name: "recorded-output",
      version: "1",
      kind: "recorded",
      tiers: ["code-tests"],
    };
    const ok = { schemaVersion: 1, residencyDecidedOn: null, readers: [recorded] };
    expect(ApprovedReaderList.safeParse(ok).success).toBe(true);
    const wide = { ...ok, readers: [{ ...recorded, tiers: ["code-tests", "production-real"] }] };
    expect(ApprovedReaderList.safeParse(wide).success).toBe(false);
    expect(ApprovedReaderList.safeParse({ ...ok, readers: [recorded, recorded] }).success).toBe(
      false,
    );
  });
});
