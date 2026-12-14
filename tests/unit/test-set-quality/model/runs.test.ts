// Step 45 (Bolt 26): the pure rules of accuracy runs, promotion and exports (BR8.2 to BR8.10,
// BR9.1 to BR9.4; RF1 A, RF2 A; security-design section 6). Made-up runs and bills only.
import type { AccuracyRunId, CheckId } from "@/contracts/types/ids";
import type { PromotionBasis } from "@/contracts/types/interfaces/units";
import {
  EXPORT_PART_BYTES,
  MAX_EXPORT_BYTES,
  PromotionRecord,
  allPartsServed,
  basisChanged,
  exactOf,
  figureOf,
  gate,
  isNewer,
  lessThan,
  measuresLibrary,
  missedIssueRateOf,
  newestFirst,
  partCountOf,
  partRange,
  realBillsOf,
  servedParts,
  tarBytes,
  tarEntryBytes,
  versionNumber,
  withPart,
  withdrawnSinceOf,
  type AccuracyRunRecord,
  type GateInput,
} from "@/units/test-set-quality/model/runs";

import { RUN_CHECK as CHECK, runBill as bill, syntheticRun } from "./runFixtures";

const BASIS: PromotionBasis = {
  versionInForce: "5.2026-12-01",
  lastNonPromotionVersion: "5.2026-12-01",
  changedSinceRun: false,
  checkState: "shadow",
};

function gateOf(over: Partial<GateInput> = {}) {
  return gate({
    checkId: CHECK,
    checkClass: "likely-error",
    run: syntheticRun(),
    otherRuns: [],
    realBills: 2,
    basis: BASIS,
    ...over,
  });
}

describe("exact fractions (BR8.5)", () => {
  it("reads the decimal the file wrote, exponent forms included", () => {
    expect(exactOf(0.9)).toEqual({ num: BigInt("9"), den: BigInt("10") });
    expect(exactOf(0.8999)).toEqual({ num: BigInt("8999"), den: BigInt("10000") });
    expect(exactOf(1)).toEqual({ num: BigInt("1"), den: BigInt("1") });
    expect(exactOf(1e-7)).toEqual({ num: BigInt("1"), den: BigInt("10000000") });
    expect(exactOf(1e21)).toEqual({ num: BigInt("1000000000000000000000"), den: BigInt("1") });
    expect(() => exactOf(-0.1)).toThrow(RangeError);
    expect(() => exactOf(Number.NaN)).toThrow(RangeError);
  });

  it("compares by cross-multiplication: 0.9 is not below 0.90, 0.8999 is", () => {
    expect(lessThan(0.9, 0.9)).toBe(false);
    expect(lessThan(0.8999, 0.9)).toBe(true);
    expect(lessThan(0.75, 0.75)).toBe(false);
    expect(lessThan(0.74, 0.75)).toBe(true);
    expect(lessThan(0.7500001, 0.75)).toBe(false);
  });
});

describe("versions and run order", () => {
  it("reads a label's number, and refuses a value that is not a label", () => {
    expect(versionNumber("14.2026-04-01")).toBe(14);
    expect(versionNumber("v14")).toBeUndefined();
  });

  it("orders by ranAt, ties by the larger runId", () => {
    const a = syntheticRun({ runId: "run-a" });
    const b = syntheticRun({
      runId: "run-b",
      accuracyRunId: "arn_SyntheticRun0000000002" as AccuracyRunId,
    });
    const c = syntheticRun({
      runId: "run-0",
      ranAt: "2026-12-02T10:00:00.000Z",
      accuracyRunId: "arn_SyntheticRun0000000003" as AccuracyRunId,
    });
    expect(isNewer(b, a)).toBe(true);
    expect(isNewer(a, b)).toBe(false);
    expect(newestFirst([a, c, b]).map((r) => r.runId)).toEqual(["run-0", "run-b", "run-a"]);
  });

  it("a run measures the library when its version is at or after the last non-promotion version", () => {
    expect(measuresLibrary({ ruleLibraryVersion: "5.2026-12-01" }, BASIS)).toBe(true);
    expect(measuresLibrary({ ruleLibraryVersion: "6.2026-12-09" }, BASIS)).toBe(true);
    expect(measuresLibrary({ ruleLibraryVersion: "4.2026-11-01" }, BASIS)).toBe(false);
    expect(measuresLibrary({ ruleLibraryVersion: "not-a-label" }, BASIS)).toBe(false);
  });
});

describe("the promotion gate (BR8.2 to BR8.10)", () => {
  it("passes exactly at 10 bills with the error, 30 without and precision at the target (S9)", () => {
    expect(gateOf()).toEqual([]);
  });

  it("refuses 9 with the error and 29 without, naming each count (S10)", () => {
    const run = syntheticRun({
      perCheck: [
        { checkId: CHECK, billsWithError: 9, billsWithout: 29, precision: 0.9, missedIssueRate: 0 },
      ],
    });
    expect(gateOf({ run })).toEqual([
      { kind: "bills-with-error", measured: 9, required: 10 },
      { kind: "bills-without", measured: 29, required: 30 },
    ]);
  });

  it("applies the class target: worth-asking at 0.75 passes 0.75 and refuses 0.74 (S11), no-class at 0.9", () => {
    const at = (precision: number) =>
      syntheticRun({
        perCheck: [
          { checkId: CHECK, billsWithError: 10, billsWithout: 30, precision, missedIssueRate: 0 },
        ],
      });
    expect(gateOf({ checkClass: "worth-asking", run: at(0.75) })).toEqual([]);
    expect(gateOf({ checkClass: "worth-asking", run: at(0.74) })).toEqual([
      { kind: "precision", measured: 0.74, required: 0.75 },
    ]);
    expect(gateOf({ checkClass: "no-class", run: at(0.8999) })).toEqual([
      { kind: "precision", measured: 0.8999, required: 0.9 },
    ]);
    expect(gateOf({ checkClass: "likely-error", run: at(0.9) })).toEqual([]);
  });

  it("does not refuse for promotion-only versions after the run (RF1 A), but does for an edit (S18)", () => {
    expect(
      gateOf({ basis: { ...BASIS, versionInForce: "7.2026-12-03", changedSinceRun: false } }),
    ).toEqual([]);
    expect(gateOf({ basis: { ...BASIS, changedSinceRun: true } })).toEqual([
      { kind: "library-changed-since-run" },
    ]);
  });

  it("refuses with no-real-bills when the run names synthetic bills only (RF2 A, S19)", () => {
    expect(gateOf({ realBills: 0 })).toEqual([{ kind: "no-real-bills", measured: 0, required: 1 }]);
  });

  it("refuses when a newer run that still measures the library exists (S12)", () => {
    const newer = syntheticRun({
      accuracyRunId: "arn_SyntheticRun0000000002" as AccuracyRunId,
      runId: "run-2026-12-02",
      ranAt: "2026-12-02T10:00:00.000Z",
    });
    expect(gateOf({ otherRuns: [newer] })).toEqual([{ kind: "newer-run-exists" }]);
  });

  it("is not blocked by a newer run that is invalid against the library, or an older run", () => {
    const stale = syntheticRun({
      accuracyRunId: "arn_SyntheticRun0000000002" as AccuracyRunId,
      runId: "run-2026-12-02",
      ranAt: "2026-12-02T10:00:00.000Z",
      ruleLibraryVersion: "4.2026-11-30",
    });
    const older = syntheticRun({
      accuracyRunId: "arn_SyntheticRun0000000003" as AccuracyRunId,
      runId: "run-2026-11-30",
      ranAt: "2026-11-30T10:00:00.000Z",
    });
    expect(gateOf({ otherRuns: [stale, older] })).toEqual([]);
  });

  it("decides a ranAt tie by the larger runId", () => {
    const tieLarger = syntheticRun({
      accuracyRunId: "arn_SyntheticRun0000000002" as AccuracyRunId,
      runId: "run-2026-12-01-b",
    });
    const tieSmaller = syntheticRun({
      accuracyRunId: "arn_SyntheticRun0000000003" as AccuracyRunId,
      runId: "run-2026-12-01-0",
    });
    expect(gateOf({ otherRuns: [tieLarger] })).toEqual([{ kind: "newer-run-exists" }]);
    expect(gateOf({ otherRuns: [tieSmaller] })).toEqual([]);
  });

  it("names every shortfall in order, and stops at not-measured for an unmeasured check", () => {
    const run = syntheticRun({ perCheck: [] });
    const newer = syntheticRun({
      accuracyRunId: "arn_SyntheticRun0000000002" as AccuracyRunId,
      runId: "run-z",
      ruleLibraryVersion: "9.2026-12-05",
    });
    expect(
      gateOf({
        run,
        otherRuns: [newer],
        realBills: 0,
        basis: {
          ...BASIS,
          changedSinceRun: true,
          lastNonPromotionVersion: "9.2026-12-05",
          checkState: "live",
        },
      }).map((s) => s.kind),
    ).toEqual([
      "library-changed-since-run",
      "newer-run-exists",
      "no-real-bills",
      "already-live",
      "not-measured",
    ]);
  });

  it("counts the run's real bills by source, and its withdrawn bills (BR6.7, BR8.10)", () => {
    const run = syntheticRun();
    const sources = new Map([
      [bill(1), { source: "consented" as const }],
      [bill(2), { source: "synthetic" as const }],
    ]);
    expect(realBillsOf(run, sources)).toBe(1);
    expect(realBillsOf(run, new Map([[bill(2), { source: "beta" as const }]]))).toBe(1);
    expect(withdrawnSinceOf(run, new Set([bill(2)]))).toBe(1);
    expect(withdrawnSinceOf(run, new Set())).toBe(0);
  });

  it("sees a basis change in the version, changedSinceRun or the check state only", () => {
    expect(basisChanged(BASIS, { ...BASIS })).toBe(false);
    expect(basisChanged(BASIS, { ...BASIS, versionInForce: "6.2026-12-02" })).toBe(true);
    expect(basisChanged(BASIS, { ...BASIS, changedSinceRun: true })).toBe(true);
    expect(basisChanged(BASIS, { ...BASIS, checkState: "off" })).toBe(true);
    expect(basisChanged(BASIS, { ...BASIS, lastNonPromotionVersion: "4.2026-11-01" })).toBe(false);
  });

  it("a promotion record holds only passing counts and the two targets", () => {
    const record = {
      promotionId: "prm_SyntheticPromotion0001",
      checkId: CHECK,
      accuracyRunId: "arn_SyntheticRun0000000001",
      ruleLibraryVersion: "5.2026-12-01",
      realBillsInRun: 1,
      checkClass: "likely-error",
      target: 0.9,
      billsWithError: 10,
      billsWithout: 30,
      measuredPrecision: 0.9,
      status: "pending",
      promotedBy: "stf_SyntheticOpsAccount001",
      requestedAt: "2026-12-02T10:00:00.000Z",
    };
    expect(PromotionRecord.safeParse(record).success).toBe(true);
    expect(PromotionRecord.safeParse({ ...record, billsWithError: 9 }).success).toBe(false);
    expect(PromotionRecord.safeParse({ ...record, target: 0.8 }).success).toBe(false);
    expect(PromotionRecord.safeParse({ ...record, failedReason: "basis-changed" }).success).toBe(
      true,
    );
    expect(PromotionRecord.safeParse({ ...record, failedReason: "free text" }).success).toBe(false);
  });
});

describe("dashboard figures (BR9.1 to BR9.4)", () => {
  const runs = newestFirst(
    Array.from({ length: 12 }, (_, i) =>
      syntheticRun({
        accuracyRunId: `arn_SyntheticRun${String(i + 10).padStart(10, "0")}` as AccuracyRunId,
        runId: `run-${String(i).padStart(2, "0")}`,
        ranAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
        lineAccuracyPdf: 0.9 + i / 200,
      }),
    ),
  );

  it("shows the newest value, the one before and up to 10 runs of trend, newest first", () => {
    const pdf = figureOf(runs, (r) => r.lineAccuracyPdf, 0.95);
    expect(pdf?.latest).toBeCloseTo(0.955);
    expect(pdf?.previous).toBeCloseTo(0.95);
    expect(pdf?.trend).toHaveLength(10);
    expect(pdf?.flagged).toBe(false);
    expect(figureOf([runs[11]], (r) => r.lineAccuracyPdf, 0.95)).toMatchObject({ flagged: true });
    expect(figureOf([runs[11]], (r) => r.lineAccuracyPdf, 0.95)?.previous).toBeUndefined();
  });

  it("answers no figure when the newest run did not measure it, and skips unmeasured runs in the trend", () => {
    const pick = (r: AccuracyRunRecord) => (r.runId === "run-10" ? undefined : 1);
    expect(figureOf(runs, (r) => (r.runId === "run-11" ? undefined : 1), 0.9)).toBeUndefined();
    expect(figureOf(runs, pick, 0.9)?.trend).toHaveLength(9);
    expect(figureOf([], () => 1, 0.9)).toBeUndefined();
  });

  it("weights the missed-issue rate by bills with the error, and says not measured at none (BR9.3)", () => {
    const run = syntheticRun({
      perCheck: [
        {
          checkId: CHECK,
          billsWithError: 10,
          billsWithout: 30,
          precision: 1,
          missedIssueRate: 0.2,
        },
        {
          checkId: "chk_cal-02" as CheckId,
          billsWithError: 30,
          billsWithout: 30,
          precision: 1,
          missedIssueRate: 0.6,
        },
      ],
    });
    expect(missedIssueRateOf(run)).toBeCloseTo(0.5);
    expect(missedIssueRateOf({ perCheck: [] })).toBeUndefined();
  });
});

describe("export sizing and served parts (security-design section 6)", () => {
  it("sizes a tar exactly: a header and padded content per file, and two end blocks", () => {
    expect(tarEntryBytes(0)).toBe(512);
    expect(tarEntryBytes(1)).toBe(1024);
    expect(tarEntryBytes(512)).toBe(1024);
    expect(tarEntryBytes(513)).toBe(1536);
    expect(tarBytes([1, 512])).toBe(1024 + 1024 + 1024);
    expect(MAX_EXPORT_BYTES).toBe(2_147_483_648);
  });

  it("splits into 4 MiB parts, at most 512", () => {
    expect(partCountOf(1)).toBe(1);
    expect(partCountOf(EXPORT_PART_BYTES)).toBe(1);
    expect(partCountOf(EXPORT_PART_BYTES + 1)).toBe(2);
    expect(partCountOf(MAX_EXPORT_BYTES)).toBe(512);
    expect(partRange(EXPORT_PART_BYTES + 10, 2)).toEqual({
      start: EXPORT_PART_BYTES,
      end: EXPORT_PART_BYTES + 10,
    });
  });

  it("records parts in the bit set, in any order and more than once", () => {
    let hex = "";
    hex = withPart(hex, 3);
    expect(hex).toBe("04");
    hex = withPart(hex, 1);
    hex = withPart(hex, 9);
    expect(hex).toBe("0501");
    expect(servedParts(hex)).toEqual([1, 3, 9]);
    expect(withPart(hex, 3)).toBe(hex);
    expect(allPartsServed(hex, 3)).toBe(false);
    expect(allPartsServed(withPart(hex, 2), 3)).toBe(true);
    expect(servedParts(withPart("", 512))).toEqual([512]);
    expect(withPart("", 512)).toHaveLength(128);
    expect(() => withPart("", 0)).toThrow(RangeError);
    expect(() => withPart("", 513)).toThrow(RangeError);
  });
});
