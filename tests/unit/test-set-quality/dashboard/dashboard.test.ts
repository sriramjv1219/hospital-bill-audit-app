// The dashboard (code-generation Steps 49 and 51; BR9.1 to BR9.5; AC10.3.1, AC10.3.2, AC9.4.1,
// AC9.4.3, AC9.4.4, AC9.4.7). In-memory store, fake rules-access and clock, scripted ratings.
// Synthetic data only.
import type { GroupedRatings } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { syntheticSet } from "../bolt25";
import { CAL_01, codeOf, DUP_03, imported, SESSION_A } from "../bolt26";
import { ADMIN, decide, OPS_A, registerConsented, scenario, SUPPORT } from "../scenario";

const RATINGS: GroupedRatings = {
  threshold: 5,
  totalRecords: 0,
  groups: [],
  other: { records: 0 },
};

async function withRuns(over: Parameters<typeof scenario>[0] = {}) {
  const h = scenario(over);
  await decide(h);
  const real = await registerConsented(h);
  const synthetic = await syntheticSet(h);
  return { h, real, synthetic };
}

describe("the dashboard (W10; BR9.1 to BR9.5)", () => {
  it("BR9.2 answers no-run-yet, never zeros, with the ratings", async () => {
    const { h } = await withRuns({ ratings: async () => ok(RATINGS) });
    const r = await h.unit.dashboard({ staffId: ADMIN });
    expect(r).toEqual({
      ok: true,
      value: {
        state: "no-run-yet",
        ratings: { state: "available", ratings: RATINGS },
        pendingPromotions: [],
      },
    });
  });

  it("answers the newest run's figures with the previous value, trend and the 95% and 90% flags", async () => {
    const { h, real, synthetic } = await withRuns({ ratings: async () => ok(RATINGS) });
    const older = await imported(h, [real, synthetic[0]!], {
      runId: "run-1",
      ranAt: "2026-12-10T10:00:00.000Z",
      lineAccuracyPdf: 0.96,
      lineAccuracyPhoto: 0.92,
    });
    const newer = await imported(h, [real, synthetic[1]!], {
      runId: "run-2",
      ranAt: "2026-12-11T10:00:00.000Z",
      lineAccuracyPdf: 0.94,
      lineAccuracyPhoto: 0.9,
    });
    const r = await h.unit.dashboard({ staffId: ADMIN });
    if (!r.ok || r.value.state !== "runs") throw new Error("no runs");
    const d = r.value;
    expect(d.latestRun.accuracyRunId).toBe(newer);
    expect(d.readingPdf).toEqual({
      latest: 0.94,
      previous: 0.96,
      trend: [
        { accuracyRunId: newer, value: 0.94 },
        { accuracyRunId: older, value: 0.96 },
      ],
      target: 0.95,
      flagged: true,
    });
    // Exactly at 90% is not flagged.
    expect(d.readingPhoto).toMatchObject({ latest: 0.9, target: 0.9, flagged: false });
    // Per check, in ID order: CAL-01 at its 0.9 target, DUP-03 below its 0.75 target.
    expect(d.checks.map((c) => [c.checkId, c.checkClass, c.flagged])).toEqual([
      [CAL_01, "likely-error", false],
      [DUP_03, "worth-asking", true],
    ]);
    // BR9.3: weighted by bills with the error: (0.1 * 10 + 0.2 * 12) / 22.
    expect(d.missedIssueRate).toBeCloseTo((0.1 * 10 + 0.2 * 12) / 22, 10);
    expect(d.coverage.byState).toEqual({ kerala: 2 });
    expect(d.runs.map((x) => x.accuracyRunId)).toEqual([newer, older]);
  });

  it("marks runs with a withdrawn bill and lists pending promotions (BR6.7)", async () => {
    const { h, real } = await withRuns({ setCheckLiveTimeoutMs: 10 });
    h.access.steppedUp.add(SESSION_A);
    const runId = await imported(h, [real]);
    h.access.live = () => new Promise(() => undefined);
    const p = await h.unit.promote({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      checkId: CAL_01,
      accuracyRunId: runId,
    });
    expect(p.ok && p.value.state).toBe("pending");
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: real })).ok).toBe(true);
    const r = await h.unit.dashboard({ staffId: OPS_A });
    if (!r.ok || r.value.state !== "runs") throw new Error("no runs");
    expect(r.value.runs[0]?.withdrawnSince).toBe(1);
    expect(r.value.pendingPromotions.map((x) => [x.checkId, x.state, x.withdrawnSince])).toEqual([
      [CAL_01, "pending", 1],
    ]);
  });

  it("BR9.5 a slow, failing or throwing groupedRatings gives ratings unavailable", async () => {
    const slow = await withRuns({
      ratings: () => new Promise((resolve) => setTimeout(() => resolve(ok(RATINGS)), 200)),
      ratingsTimeoutMs: 20,
    });
    const answer = await slow.h.unit.dashboard({ staffId: ADMIN });
    expect(answer.ok && answer.value.ratings).toEqual({ state: "unavailable" });
    const failing = await withRuns({ ratings: async () => fail("SERVICE_UNAVAILABLE", "down") });
    const failed = await failing.h.unit.dashboard({ staffId: ADMIN });
    expect(failed.ok && failed.value.ratings).toEqual({ state: "unavailable" });
    const throwing = await withRuns({
      ratings: async () => {
        throw new Error("boom");
      },
    });
    const thrown = await throwing.h.unit.dashboard({ staffId: ADMIN });
    expect(thrown.ok && thrown.value.ratings).toEqual({ state: "unavailable" });
    const none = await withRuns();
    const unwired = await none.h.unit.dashboard({ staffId: ADMIN });
    expect(unwired.ok && unwired.value.ratings).toEqual({ state: "unavailable" });
  });

  it("is for ops and domain admin: support is ROLE_DENIED; an unknown field is refused", async () => {
    const { h } = await withRuns();
    expect(codeOf(await h.unit.dashboard({ staffId: SUPPORT }))).toBe("ROLE_DENIED");
    expect(codeOf(await h.unit.dashboard({ staffId: ADMIN, extra: 1 }))).not.toBe("ok");
  });

  it("reads afresh on every open: a new run shows at once (no cache)", async () => {
    const { h, real } = await withRuns();
    const before = await h.unit.dashboard({ staffId: ADMIN });
    expect(before.ok && before.value.state).toBe("no-run-yet");
    await imported(h, [real]);
    const after = await h.unit.dashboard({ staffId: ADMIN });
    expect(after.ok && after.value.state).toBe("runs");
  });
});
