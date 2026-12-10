// SYNTHETIC - NOT REAL DATA. Builders for findings-report tests: made-up sessions, bills, check
// results and rule snapshots. No real or redacted bill is ever used (team.md Testing Posture).
import type {
  BillDocumentId,
  CheckId,
  CheckRunId,
  FileId,
  LineId,
  SessionId,
} from "@/contracts/types/ids";
import type {
  CheckOutcome,
  CheckResult,
  LineDigest,
  ReportBillDetailsInput,
  RuleSnapshot,
} from "@/contracts/types/shapes";

/** A valid typed ID: the prefix plus 22 URL-safe characters built from `n`. */
export function idOf<T extends string>(prefix: string, n: number | string): T {
  return `${prefix}${String(n)
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .padStart(22, "0")
    .slice(-22)}` as T;
}

export const sid = (n: number | string = 1) => idOf<SessionId>("ses_", n);
export const lid = (n: number | string) => idOf<LineId>("lin_", n);
export const did = (n: number | string = 1) => idOf<BillDocumentId>("bdc_", n);
export const fid = (n: number | string = 1) => idOf<FileId>("fil_", n);
export const crn = (n: number | string = 1) => idOf<CheckRunId>("crn_", n);
export const chk = (code: string) => `chk_${code.toLowerCase()}` as CheckId;

/** A made-up line, with defaults for everything but its number and amount. */
export function line(n: number, netAmount: number, extra: Partial<LineDigest> = {}): LineDigest {
  return {
    lineId: lid(n),
    lineKey: `bill-4521:${n}`,
    billDocumentId: did(1),
    page: 1 + Math.floor((n - 1) / 30),
    lineNumber: n,
    descriptionAsRead: `SYNTHETIC ITEM ${n}`,
    category: "Medical Consumables",
    lineKind: "charge",
    serviceDate: "2026-03-12",
    netAmount,
    ...extra,
  };
}

/** Made-up bill details around the given lines. */
export function billDetails(
  lines: LineDigest[],
  extra: Partial<ReportBillDetailsInput> = {},
): ReportBillDetailsInput {
  return {
    hospitalName: "Synthetic General Hospital",
    billStage: "at-discharge",
    billTotal: lines.reduce((sum, l) => sum + l.netAmount, 0),
    advancesPaid: 0,
    balanceDue: lines.reduce((sum, l) => sum + l.netAmount, 0),
    unassessedAmount: 0,
    billDocuments: [
      {
        billDocumentId: did(1),
        billKey: "4521",
        kind: "final-bill",
        billNumber: "4521",
        billDate: "2026-03-12",
        inCaseTotal: true,
      },
    ],
    lines,
    unreadLines: [],
    ...extra,
  };
}

let resultCounter = 0;

/** A made-up check result on the given lines, with shares when given. */
export function result(
  code: string,
  lines: LineDigest[],
  extra: Partial<CheckResult> & { shares?: number[] } = {},
): CheckResult {
  const { shares, ...rest } = extra;
  resultCounter += 1;
  const lineShares = shares
    ? Object.fromEntries(lines.map((l, i) => [l.lineId, shares[i] ?? 0]))
    : undefined;
  const affected = shares ? shares.reduce((a, b) => a + b, 0) : 0;
  return {
    resultKey: `${code}:${resultCounter.toString(16).padStart(32, "0")}`,
    kind: "finding",
    suggestedClass: "likely-error",
    confidence: "high",
    whoToAsk: "ask-the-hospital",
    lineRefs: lines.map((l) => ({
      lineId: l.lineId,
      billDocumentId: l.billDocumentId,
      page: l.page,
      position: { page: l.page, box: { x: 0, y: 0, w: 1, h: 0.05 } },
    })),
    documentRefs: [fid(1)],
    affectedAmount: affected,
    facts: {},
    ...(lineShares ? { lineShares } : {}),
    ...rest,
  };
}

/** A live outcome of one check with the given results. */
export function outcome(
  code: string,
  results: CheckResult[],
  extra: Partial<CheckOutcome> = {},
): CheckOutcome {
  return {
    checkId: chk(code),
    outcome: results.length > 0 ? "finding" : "no-finding",
    stateAtRun: "live",
    ...(results.length > 0 ? { results } : {}),
    ...extra,
  };
}

/** A made-up rule snapshot with every named check live. */
export function snapshot(codes: string[], extra: Partial<RuleSnapshot> = {}): RuleSnapshot {
  return {
    schemaVersion: 1,
    ruleLibraryVersion: "1.2026-12-02",
    referenceDataVersions: { "nppa-ceiling": "2026-11" },
    checks: codes.map((code) => ({ checkId: chk(code), state: "live", thresholds: {} })),
    referenceItems: {},
    catalogue: {},
    labellingSettings: { complexCategories: ["ICU/HDU"], medicalNecessityIsComplex: true },
    ...extra,
  };
}
