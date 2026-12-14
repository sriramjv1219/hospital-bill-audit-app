import "server-only";
import type { CoverageReport, TestBillCoverage } from "@/contracts/types/interfaces/units";
import type { TestBillRecord } from "@/units/test-set-quality/model/entities";

/** The coverage target of the set (BR9.6; AC9.1.5): a floor of 300 and a ceiling of 500. */
export const COVERAGE_FLOOR = 300;
export const COVERAGE_CEILING = 500;

/** The coverage labels the report counts by, in report order (BR9.6, BR1.4). */
export const COVERAGE_KEYS = [
  "indianState",
  "hospitalType",
  "procedureType",
  "billType",
  "documentFormat",
  "captureQuality",
  "hasDischargeSummary",
] as const satisfies readonly (keyof TestBillCoverage)[];

/**
 * The coverage report (BR9.6): in-set bills only (withdrawn and not-yet-checked bills are not
 * counted), the count against 300 and 500, and the count per value of each coverage label. The
 * discharge-summary flag is counted as `yes` or `no`. Values are sorted, so the same register always
 * gives the same report.
 */
export function coverageReport(bills: readonly TestBillRecord[]): CoverageReport {
  const inSet = bills.filter((b) => b.state === "in-set");
  const byLabel: Record<string, Record<string, number>> = {};
  for (const key of COVERAGE_KEYS) {
    const counts = new Map<string, number>();
    for (const bill of inSet) {
      const raw = bill.coverage[key];
      const value = typeof raw === "boolean" ? (raw ? "yes" : "no") : raw;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    byLabel[key] = Object.fromEntries([...counts.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  return { inSet: inSet.length, floor: COVERAGE_FLOOR, ceiling: COVERAGE_CEILING, byLabel };
}
