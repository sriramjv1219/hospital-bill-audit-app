// Model-test builders (synthetic data only).
import type { TestBillId } from "@/contracts/types/ids";
import type { TestBillRecord } from "@/units/test-set-quality/model/entities";

export const BILL = "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId;

export const COVERAGE = {
  documentFormat: "pdf",
  captureQuality: "digital",
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  hasDischargeSummary: true,
} as const;

let n = 0;
/** A test bill record; `n` keeps IDs distinct. */
export function billRecord(overrides: Partial<TestBillRecord> = {}): TestBillRecord {
  n += 1;
  const id = `tbl_${String(n).padStart(22, "0")}` as TestBillId;
  return {
    testBillId: id,
    source: "synthetic",
    state: "in-set",
    coverage: { ...COVERAGE },
    registeredAt: "2026-12-13T10:00:00.000Z",
    ...overrides,
  };
}
