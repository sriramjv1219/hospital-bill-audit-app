// Synthetic test data builders for the contracts unit. Every value is invented.

/** An ID with the given prefix and a fixed, well-formed 22-character random part. */
export function fakeId(prefix: string, fill = "A"): string {
  return `${prefix}${fill.repeat(22).slice(0, 22)}`;
}

/** A valid C5 accuracy result file (synthetic scores only). */
export function validAccuracyFile(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    runId: "run-2026-11-15-a",
    ranAt: "2026-11-15T10:00:00Z",
    readerName: "recorded-output",
    readerVersion: "1",
    promptOrModelVersion: "p1",
    ruleLibraryVersion: "stand-in-0",
    referenceDataVersions: { "reference-prices": "stand-in-0" },
    serviceApproved: true,
    perBill: [{ testBillId: fakeId("tbl_"), lineAccuracy: 0.97, format: "pdf" }],
    lineAccuracyPdf: 0.97,
    lineAccuracyPhoto: 0.91,
    perCheck: [
      {
        checkId: "chk_duplicate-charges",
        billsWithError: 10,
        billsWithout: 30,
        precision: 0.92,
        missedIssueRate: 0.05,
      },
    ],
    coverage: {
      byState: { KA: 3 },
      byHospitalType: { private: 3 },
      byProcedure: { appendectomy: 1 },
      byFormat: { pdf: 3 },
      byCaptureQuality: { good: 3 },
    },
  };
}

/** A valid rule snapshot (synthetic). */
export function validRuleSnapshot(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    ruleLibraryVersion: "test-1",
    referenceDataVersions: { "reference-prices": "test-1" },
    checks: [{ checkId: "chk_duplicate-charges", state: "live", thresholds: {} }],
    referenceItems: {},
    catalogue: {},
    labellingSettings: { complexCategories: [], medicalNecessityIsComplex: true },
  };
}

/** Deep clone for mutating builder output in a test. */
export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
