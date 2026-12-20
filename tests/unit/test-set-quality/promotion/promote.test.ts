// The promotion gate, the two-read sequence and settling (code-generation Steps 48 and 51; S9 to
// S13; BR8.1 to BR8.12; AC9.3.3, AC10.1.2 to AC10.1.4; reliability-design section 2). In-memory
// store, fake rules-access and clock. Synthetic data only.
import type { PromotionId } from "@/contracts/types/ids";
import type { PromotionBasis } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { syntheticSet } from "../bolt25";
import { CAL_01, codeOf, detailsOf, DUP_03, imported, SESSION_A, STALE_A } from "../bolt26";
import { DEFAULT_BASIS } from "../harness";
import { ADMIN, decide, OPS_A, registerConsented, scenario, SUPPORT } from "../scenario";

const MIN = 60_000;

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

async function ready(over: Parameters<typeof scenario>[0] = {}) {
  const h = scenario({ setCheckLiveTimeoutMs: 20, ...over });
  h.access.steppedUp.add(SESSION_A);
  await decide(h);
  const real = await registerConsented(h);
  const synthetic = await syntheticSet(h);
  const runId = await imported(h, [real, ...synthetic.slice(0, 3)]);
  return { h, real, synthetic, runId };
}

const promoteBy = (
  h: Awaited<ReturnType<typeof ready>>["h"],
  accuracyRunId: Awaited<ReturnType<typeof ready>>["runId"],
  checkId = CAL_01,
  staffSessionId = SESSION_A,
) => h.unit.promote({ staffId: OPS_A, staffSessionId, checkId, accuracyRunId });

const records = async (h: Awaited<ReturnType<typeof ready>>["h"]) => {
  const r = await h.store.transaction("app", async (tx) => ok(await tx.promotions()));
  return r.ok ? r.value : [];
};

describe("the promotion gate (BR8.1 to BR8.6, BR8.10)", () => {
  it("S9 a likely-error check at the boundary is applied: setCheckLive gets basis 2's version and the record ID", async () => {
    const { h, runId } = await ready();
    const r = await promoteBy(h, runId);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value).toMatchObject({
      state: "applied",
      checkId: CAL_01,
      checkClass: "likely-error",
      target: 0.9,
      billsWithError: 10,
      billsWithout: 30,
      measuredPrecision: 0.9,
      realBillsInRun: 1,
      ruleLibraryVersion: DEFAULT_BASIS.versionInForce,
      withdrawnSince: 0,
    });
    expect(h.access.liveCalls).toEqual([
      expect.objectContaining({
        checkId: CAL_01,
        promotionRecordId: r.value.promotionId,
        expectedVersionInForce: DEFAULT_BASIS.versionInForce,
        staffSessionId: SESSION_A,
      }),
    ]);
    expect(h.access.basisCalls).toHaveLength(2);
  });

  it("needs ops with a recent second factor before anything is read", async () => {
    const { h, runId } = await ready();
    expect(codeOf(await promoteBy(h, runId, CAL_01, STALE_A))).toBe("STEP_UP_REQUIRED");
    for (const staffId of [ADMIN, SUPPORT]) {
      const r = await h.unit.promote({
        staffId,
        staffSessionId: SESSION_A,
        checkId: CAL_01,
        accuracyRunId: runId,
      });
      expect(codeOf(r)).toBe("ROLE_DENIED");
    }
    expect(h.access.basisCalls).toHaveLength(0);
    expect(await records(h)).toEqual([]);
  });

  it("S10 nine bills with the error is PROMOTION_GATE_FAILED naming the shortfall, writing nothing", async () => {
    const h0 = await ready();
    const runId = await imported(h0.h, [h0.real], {
      runId: "run-short",
      ranAt: "2026-12-12T11:00:00.000Z",
      perCheck: [
        {
          checkId: CAL_01,
          billsWithError: 9,
          billsWithout: 30,
          precision: 0.95,
          missedIssueRate: 0,
        },
      ],
    });
    const r = await promoteBy(h0.h, runId);
    expect(codeOf(r)).toBe("PROMOTION_GATE_FAILED");
    expect(detailsOf(r)).toEqual({
      shortfalls: [{ kind: "bills-with-error", measured: 9, required: 10 }],
    });
    expect(await records(h0.h)).toEqual([]);
    expect(h0.h.access.liveCalls).toEqual([]);
    expect(h0.h.access.basisCalls).toHaveLength(1);
  });

  it("S11 a worth-asking check at 0.74 is short of 0.75", async () => {
    const { h, runId } = await ready();
    const r = await promoteBy(h, runId, DUP_03);
    expect(detailsOf(r)).toEqual({
      shortfalls: [{ kind: "precision", measured: 0.74, required: 0.75 }],
    });
  });

  it("refuses a synthetic-only run with no-real-bills (RF2 A)", async () => {
    const { h, synthetic } = await ready();
    const runId = await imported(h, synthetic.slice(0, 4), {
      runId: "run-syn",
      ranAt: "2026-12-12T12:00:00.000Z",
    });
    const r = await promoteBy(h, runId);
    expect(detailsOf(r)).toEqual({
      shortfalls: [{ kind: "no-real-bills", measured: 0, required: 1 }],
    });
  });

  it("lists every shortfall in the fixed order", async () => {
    const { h, synthetic } = await ready();
    const runId = await imported(h, synthetic.slice(0, 2), {
      runId: "run-all-short",
      ranAt: "2026-12-11T10:00:00.000Z",
      perCheck: [
        {
          checkId: CAL_01,
          billsWithError: 2,
          billsWithout: 3,
          precision: 0.5,
          missedIssueRate: 0.5,
        },
      ],
    });
    h.access.basisFor = () => ok({ ...DEFAULT_BASIS, changedSinceRun: true, checkState: "live" });
    const r = await promoteBy(h, runId);
    expect((detailsOf(r)?.shortfalls as { kind: string }[]).map((s) => s.kind)).toEqual([
      "library-changed-since-run",
      "newer-run-exists",
      "no-real-bills",
      "already-live",
      "bills-with-error",
      "bills-without",
      "precision",
    ]);
  });

  it("S12 an older run is refused newer-run-exists once a newer run measures the same library", async () => {
    const { h, real, runId } = await ready();
    await imported(h, [real], { runId: "run-newer", ranAt: "2026-12-12T12:00:00.000Z" });
    expect(detailsOf(await promoteBy(h, runId))).toEqual({
      shortfalls: [{ kind: "newer-run-exists" }],
    });
  });

  it("answers NOT_FOUND for an undeclared check and an unknown run", async () => {
    const { h, runId } = await ready();
    expect(codeOf(await promoteBy(h, runId, "chk_zzz-99" as typeof CAL_01))).toBe("NOT_FOUND");
    expect(codeOf(await promoteBy(h, "arn_SyntheticMissingRun001" as typeof runId))).toBe(
      "NOT_FOUND",
    );
  });

  it("passes a basis refusal on and writes nothing", async () => {
    const { h, runId } = await ready();
    h.access.basisFor = () => fail("NOT_FOUND", "no such check");
    expect(codeOf(await promoteBy(h, runId))).toBe("NOT_FOUND");
    expect(await records(h)).toEqual([]);
  });
});

describe("the two-read sequence (reliability-design section 2; CN-TQ3)", () => {
  it("basis 2 differing marks the record failed basis-changed, with no setCheckLive", async () => {
    const { h, runId } = await ready();
    h.access.basisFor = (_input, call) =>
      ok(call === 1 ? DEFAULT_BASIS : { ...DEFAULT_BASIS, versionInForce: "6.2026-12-13" });
    const r = await promoteBy(h, runId);
    expect(r.ok && r.value).toMatchObject({ state: "failed", failureCode: "basis-changed" });
    expect(h.access.liveCalls).toEqual([]);
  });

  it("LIBRARY_CHANGED from setCheckLive becomes basis-changed", async () => {
    const { h, runId } = await ready();
    h.access.live = async () => fail("LIBRARY_CHANGED", "moved");
    const r = await promoteBy(h, runId);
    expect(r.ok && r.value).toMatchObject({ state: "failed", failureCode: "basis-changed" });
  });

  it("another refusal is failed with its own code", async () => {
    const { h, runId } = await ready();
    h.access.live = async () => fail("PROMOTION_REQUIRED", "used");
    const r = await promoteBy(h, runId);
    expect(r.ok && r.value).toMatchObject({ state: "failed", failureCode: "PROMOTION_REQUIRED" });
  });

  it("a basis 2 refusal fails the record with that code", async () => {
    const { h, runId } = await ready();
    h.access.basisFor = (_input, call) =>
      call === 1 ? ok(DEFAULT_BASIS) : fail("NOT_FOUND", "gone");
    const r = await promoteBy(h, runId);
    expect(r.ok && r.value).toMatchObject({ state: "failed", failureCode: "NOT_FOUND" });
  });

  it("a time-out leaves the record pending: LIBRARY_BUSY under 2 minutes, settled applied on read after", async () => {
    const { h, runId } = await ready();
    h.access.live = () => new Promise(() => undefined);
    const r = await promoteBy(h, runId);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.state).toBe("pending");
    expect(codeOf(await promoteBy(h, runId))).toBe("LIBRARY_BUSY");
    h.clock.advance(2 * MIN);
    h.access.basisFor = () =>
      ok({
        ...DEFAULT_BASIS,
        checkState: "live",
        promotionRecordId: r.value.promotionId,
      } as PromotionBasis);
    const read = await h.unit.readPromotion({ staffId: ADMIN, promotionId: r.value.promotionId });
    expect(read.ok && read.value.state).toBe("applied");
  });

  it("an unknown-outcome answer (STORE_UNAVAILABLE) also leaves it pending", async () => {
    const { h, runId } = await ready();
    h.access.live = async () => fail("STORE_UNAVAILABLE", "down");
    const r = await promoteBy(h, runId);
    expect(r.ok && r.value.state).toBe("pending");
  });

  it("a pending record 2 minutes old is settled first; not-applied lets a new promotion start", async () => {
    const { h, runId } = await ready();
    h.access.live = () => new Promise(() => undefined);
    const first = await promoteBy(h, runId);
    h.clock.advance(2 * MIN);
    h.access.live = async () => ok({ ruleLibraryVersion: "6.2026-12-13" });
    const second = await promoteBy(h, runId);
    expect(second.ok && second.value.state).toBe("applied");
    const stored = await records(h);
    const old = stored.find((p) => first.ok && p.promotionId === first.value.promotionId);
    expect(old).toMatchObject({ status: "failed", failedReason: "not-applied" });
  });
});

describe("the hourly settle job (BR8.12; alert (d))", () => {
  it("settles records 2 minutes old and raises (d) for one it could not settle", async () => {
    const { h, runId } = await ready();
    h.access.live = () => new Promise(() => undefined);
    const r = await promoteBy(h, runId);
    if (!r.ok) throw new Error(r.error.code);
    const job = h.unit.jobs.find((j) => j.name === "test-set-promotion-settle")!;
    expect(job.intervalSeconds).toBe(3600);
    // Too young: nothing to settle.
    expect(await job.run()).toEqual({ ok: true, value: { processed: 0 } });
    h.clock.advance(2 * MIN);
    h.access.basisFor = () => fail("STORE_UNAVAILABLE", "rules-access down");
    expect(await job.run()).toEqual({ ok: true, value: { processed: 0 } });
    expect(logs.alerts().map((a) => a.event)).toEqual(["alert.test-set.promotion-pending"]);
    h.access.basisFor = () => ok(DEFAULT_BASIS);
    expect(await job.run()).toEqual({ ok: true, value: { processed: 1 } });
    const read = await h.unit.readPromotion({ staffId: ADMIN, promotionId: r.value.promotionId });
    expect(read.ok && read.value).toMatchObject({ state: "failed", failureCode: "not-applied" });
  });
});

describe("past promotions after a withdrawal (BR6.7, BR7.2; AC9.3.3)", () => {
  it("S13 keeps the record's counts and marks its run's withdrawn bill", async () => {
    const { h, real, runId } = await ready();
    const r = await promoteBy(h, runId);
    if (!r.ok) throw new Error(r.error.code);
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: real })).ok).toBe(true);
    const read = await h.unit.readPromotion({ staffId: ADMIN, promotionId: r.value.promotionId });
    expect(read.ok && read.value).toMatchObject({
      state: "applied",
      billsWithError: 10,
      billsWithout: 30,
      realBillsInRun: 1,
      withdrawnSince: 1,
    });
    const list = await h.unit.listPromotions({ staffId: ADMIN });
    expect(list.ok && list.value.promotions.map((p) => p.withdrawnSince)).toEqual([1]);
    const runs = await h.unit.listAccuracyRuns({ staffId: ADMIN });
    expect(runs.ok && runs.value.runs[0]?.withdrawnSince).toBe(1);
  });

  it("answers NOT_FOUND for an unknown record and ROLE_DENIED for support", async () => {
    const { h } = await ready();
    const missing = "prm_SyntheticMissingPrm001" as PromotionId;
    expect(codeOf(await h.unit.readPromotion({ staffId: ADMIN, promotionId: missing }))).toBe(
      "NOT_FOUND",
    );
    expect(codeOf(await h.unit.listPromotions({ staffId: SUPPORT }))).toBe("ROLE_DENIED");
  });
});
