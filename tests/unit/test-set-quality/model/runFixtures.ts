// Made-up accuracy runs for the Bolt 26 tests (code-generation Steps 45 and 51). Synthetic only:
// the IDs and scores are invented here.
import type { CheckId, TestBillId } from "@/contracts/types/ids";
import { AccuracyRunRecord } from "@/units/test-set-quality/model/runs";

/** The check every made-up run measures. */
export const RUN_CHECK = "chk_cal-01" as CheckId;
/** A made-up test bill ID by number. */
export const runBill = (n: number) =>
  `tbl_SyntheticRunBill${String(n).padStart(6, "0")}` as TestBillId;

/** A made-up imported run, passing the gate for {@link RUN_CHECK} as a likely-error check. */
export function syntheticRun(over: Partial<AccuracyRunRecord> = {}): AccuracyRunRecord {
  return AccuracyRunRecord.parse({
    accuracyRunId: "arn_SyntheticRun0000000001",
    runId: "run-2026-12-01-a",
    fileSha256: "a".repeat(64),
    ranAt: "2026-12-01T10:00:00.000Z",
    readerName: "synthetic-reader",
    readerVersion: "1.0.0",
    promptOrModelVersion: "p1",
    ruleLibraryVersion: "5.2026-12-01",
    referenceDataVersions: { nppa: "2026-11" },
    serviceApproved: true,
    perBill: [
      { testBillId: runBill(1), lineAccuracy: 0.97, format: "pdf" },
      { testBillId: runBill(2), lineAccuracy: 0.91, format: "photo" },
    ],
    lineAccuracyPdf: 0.97,
    lineAccuracyPhoto: 0.91,
    perCheck: [
      {
        checkId: RUN_CHECK,
        billsWithError: 10,
        billsWithout: 30,
        precision: 0.9,
        missedIssueRate: 0.1,
      },
    ],
    coverage: {
      byState: {},
      byHospitalType: {},
      byProcedure: {},
      byFormat: {},
      byCaptureQuality: {},
    },
    importedBy: "stf_SyntheticOpsAccount001",
    importedAt: "2026-12-02T10:00:00.000Z",
    ...over,
  });
}
