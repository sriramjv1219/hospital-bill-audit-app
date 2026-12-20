// Scenario builders for the Bolt 26 business-logic tests (code-generation Step 51): a made-up C5
// result file, a reconciled "real" bill (synthetic stand-in pages registered as consented under a
// test decision, functional-spec section 8) and a stepped-up ops session. Synthetic data only.
import type { AccuracyRunId, CheckId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import type { Harness } from "./harness";
import { ADMIN, inSetBill, labelFor, OPS_A } from "./scenario";

/** A stepped-up session of ops A (CN-TQ5). */
export const SESSION_A = "sts_SyntheticSessionAAAAAA" as StaffSessionId;
/** A session of ops A with no recent second factor. */
export const STALE_A = "sts_SyntheticSessionSTALEA" as StaffSessionId;
/** The check the made-up runs measure: a likely-error check (target 0.9). */
export const CAL_01 = "chk_cal-01" as CheckId;
/** A worth-asking check (target 0.75). */
export const DUP_03 = "chk_dup-03" as CheckId;

/** The code of a Result, or "ok". */
export const codeOf = (r: { ok: boolean; error?: { code: string } }) =>
  r.ok ? "ok" : (r.error?.code ?? "?");

/** The bounded details a refusal carries (CN-50). */
export const detailsOf = (r: unknown) => (r as { details?: Record<string, unknown> }).details;

/** A made-up C5 result file naming `bills`, measuring CAL-01 at the gate's boundary. */
export function c5File(bills: readonly TestBillId[], over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    runId: "run-synthetic-a",
    ranAt: "2026-12-12T10:00:00.000Z",
    readerName: "synthetic-reader",
    readerVersion: "1.0.0",
    promptOrModelVersion: "p1",
    ruleLibraryVersion: "5.2026-12-01",
    referenceDataVersions: { nppa: "2026-11" },
    serviceApproved: true,
    perBill: bills.map((testBillId, n) => ({
      testBillId,
      lineAccuracy: n % 2 === 0 ? 0.97 : 0.91,
      format: n % 2 === 0 ? "pdf" : "photo",
    })),
    lineAccuracyPdf: 0.97,
    lineAccuracyPhoto: 0.91,
    perCheck: [
      {
        checkId: CAL_01,
        billsWithError: 10,
        billsWithout: 30,
        precision: 0.9,
        missedIssueRate: 0.1,
      },
      {
        checkId: DUP_03,
        billsWithError: 12,
        billsWithout: 40,
        precision: 0.74,
        missedIssueRate: 0.2,
      },
    ],
    coverage: {
      byState: { kerala: bills.length },
      byHospitalType: { private: bills.length },
      byProcedure: { appendectomy: bills.length },
      byFormat: { pdf: bills.length },
      byCaptureQuality: { digital: bills.length },
    },
    ...over,
  };
}

/** Imports a run and answers its ID (the import must succeed). */
export async function imported(
  h: Harness,
  bills: readonly TestBillId[],
  over: Record<string, unknown> = {},
): Promise<AccuracyRunId> {
  const r = await h.unit.importAccuracyRun({ staffId: OPS_A, file: c5File(bills, over) });
  if (!r.ok) throw new Error(`import: ${r.error.code}`);
  return r.value.accuracyRunId;
}

/** An in-set bill with two identical labels, reconciled with no differences. */
export async function reconciledBill(h: Harness, index = 0): Promise<TestBillId> {
  const id = await inSetBill(h, index);
  for (const staffId of [OPS_A, ADMIN]) {
    const s = await h.unit.submitLabels({ staffId, testBillId: id, labels: labelFor(id, index) });
    if (!s.ok) throw new Error(`labels: ${s.error.code}`);
    h.clock.advance(1000);
  }
  const r = await h.unit.reconcile({
    staffId: ADMIN,
    testBillId: id,
    resolution: { settlements: [] },
    reason: "made-up reconciliation",
  });
  if (!r.ok) throw new Error(`reconcile: ${r.error.code}`);
  return id;
}
