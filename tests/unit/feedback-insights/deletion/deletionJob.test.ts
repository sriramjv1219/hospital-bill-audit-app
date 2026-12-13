// DeletionJob tests (plan Step 19; functional spec section 7; S10, S11, S18, S21, S22; BR6.1 to
// BR6.6; CN-24; Infra R-01). The PostgreSQL store runs the same rules in
// tests/db/feedback-insights/store.test.ts. Synthetic records only.
import type { ErrorCode } from "@/contracts/types/errors";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import {
  DELETION_JOB_INTERVAL_SECONDS,
  DELETION_JOB_NAME,
  DELETION_JOB_SCHEDULE,
  createDeletionJob,
} from "@/units/feedback-insights/deletion/deletionJob";
import { RECORD_RETENTION_MS } from "@/units/feedback-insights/model/record";
import { InMemoryRecordStore } from "@/units/feedback-insights/store/inMemoryRecordStore";
import { registerFeedbackInsightsLabels } from "@/units/feedback-insights/telemetry/labels";
import { captureLogs, type CapturedLogs } from "@/tests/unit/contracts/harness/logCapture";
import {
  syntheticGroups,
  syntheticRecord,
} from "@/tests/unit/feedback-insights/store/syntheticRecords";

const START = Date.UTC(2026, 2, 6, 14, 59, 59);

function world(fault?: (operation: string) => ErrorCode | undefined) {
  let now = START;
  const clock = { now: () => now };
  const store = new InMemoryRecordStore({ clock, fault });
  const job = createDeletionJob({ deletion: store, clock });
  return {
    clock,
    store,
    job,
    set: (ms: number) => void (now = ms),
    advance: (ms: number) => void (now += ms),
    async seed(count: number, storedAt = now) {
      for (let i = 0; i < count; i += 1) {
        const record = syntheticRecord({ now, storedAt, hospital: "Sunrise Hospital" });
        const stored = await store.storeRecord(record, syntheticGroups(record));
        if (!stored.ok) throw new Error(`seed failed: ${stored.error.code}`);
      }
    },
  };
}

let logs: CapturedLogs;
beforeAll(() => registerFeedbackInsightsLabels());
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());

const lines = (event: string) => logs.lines().filter((l) => l.event === event);

describe("DeletionJob", () => {
  it("is consented-record-deletion, every minute (CN-24)", () => {
    const { job } = world();
    expect(job).toMatchObject({
      name: DELETION_JOB_NAME,
      intervalSeconds: DELETION_JOB_INTERVAL_SECONDS,
      schedule: DELETION_JOB_SCHEDULE,
    });
    expect([job.name, job.intervalSeconds, job.schedule]).toEqual([
      "consented-record-deletion",
      60,
      "every minute",
    ]);
  });

  it("S10: stored at 14:59:59 gives storedHour 14:00; hidden from deleteBy, removed by the next run", async () => {
    const w = world();
    await w.seed(1);
    const [record] = w.store.allRecords();
    expect(record.storedHour).toBe("2026-03-06T14:00:00.000Z");
    const deleteBy = Date.parse(record.storedHour) + RECORD_RETENTION_MS;
    w.set(deleteBy - 1);
    const before = await w.store.groupedCounts(w.clock.now());
    expect(before.ok && before.value.find((r) => r.rowKind === "total")).toEqual({
      rowKind: "total",
      records: null,
    });
    w.set(deleteBy);
    const at = await w.store.groupedCounts(w.clock.now());
    expect(at.ok && at.value.find((r) => r.rowKind === "total")).toEqual({
      rowKind: "total",
      records: 0,
    });
    expect(w.store.allRecords()).toHaveLength(1);
    expect(await w.job.run()).toEqual({ ok: true, value: { processed: 1 } });
    expect(w.store.allRecords()).toEqual([]);
    expect(w.store.deletionRuns()).toEqual([
      { ranAt: new Date(deleteBy).toISOString(), recordsDeleted: 1, status: "succeeded" },
    ]);
  });

  it("deletes in batches of 500 until a batch comes back short", async () => {
    const w = world();
    await w.seed(1_100);
    const spy = jest.spyOn(w.store, "deleteDueRecords");
    w.advance(RECORD_RETENTION_MS);
    expect(await w.job.run()).toEqual({ ok: true, value: { processed: 1_100 } });
    expect(spy.mock.calls.map((c) => c[1])).toEqual([500, 500, 500]);
    expect(w.store.allRecords()).toEqual([]);
  });

  it("deletes run rows older than 30 days (BR6.6)", async () => {
    const w = world();
    expect((await w.job.run()).ok).toBe(true);
    w.advance(31 * 24 * 60 * 60 * 1000);
    expect((await w.job.run()).ok).toBe(true);
    expect(w.store.deletionRuns()).toHaveLength(1);
  });

  it("S11: a run failing partway keeps its deletions, records a failed run and alerts; the next run deletes the rest", async () => {
    let calls = 0;
    const w = world((op) => {
      if (op !== "deleteDueRecords") return undefined;
      calls += 1;
      return calls === 2 ? "STORE_UNAVAILABLE" : undefined;
    });
    await w.seed(700);
    w.advance(RECORD_RETENTION_MS);
    const runner = new JobRunner();
    expect(runner.register(w.job).ok).toBe(true);
    expect(await runner.runOnce(DELETION_JOB_NAME, w.clock.now())).toEqual({
      status: "failed",
      code: "STORE_UNAVAILABLE",
    });
    expect(w.store.allRecords()).toHaveLength(200);
    expect(w.store.deletionRuns()).toEqual([
      expect.objectContaining({ recordsDeleted: 500, status: "failed" }),
    ]);
    expect(lines("unit.failure")).toEqual([
      expect.objectContaining({
        code: "STORE_UNAVAILABLE",
        step: "consented-record-deletion",
        reasonCode: "deletion-failed",
      }),
    ]);
    expect(logs.alerts()).toEqual([
      expect.objectContaining({
        event: "alert.scheduled-job-failed",
        step: "consented-record-deletion",
      }),
    ]);
    w.advance(60_000);
    expect(await runner.runOnce(DELETION_JOB_NAME, w.clock.now())).toEqual({
      status: "ran",
      processed: 200,
    });
    expect(w.store.allRecords()).toEqual([]);
  });

  it("a refused time value logs clock-out-of-bounds and answers the failure", async () => {
    const w = world();
    w.store.setClockOffset(600);
    const result = await w.job.run();
    expect(result.ok ? "ok" : result.error).toEqual({
      code: "INTERNAL",
      reason: "clock-out-of-bounds",
    });
    expect(lines("unit.failure")[0]).toMatchObject({ reasonCode: "clock-out-of-bounds" });
  });

  it.each(["deleteOldRuns", "recordDeletionRun"])(
    "a %s fault answers the failure with deletion-failed",
    async (operation) => {
      const w = world((op) => (op === operation ? "STORE_UNAVAILABLE" : undefined));
      const result = await w.job.run();
      expect(result.ok).toBe(false);
      expect(lines("unit.failure")[0]).toMatchObject({ reasonCode: "deletion-failed" });
    },
  );

  it("a thrown store call answers INTERNAL with deletion-failed", async () => {
    const w = world();
    jest.spyOn(w.store, "deleteDueRecords").mockRejectedValueOnce(new Error("boom"));
    const result = await w.job.run();
    expect(result.ok ? "ok" : result.error.code).toBe("INTERNAL");
    expect(lines("unit.failure")[0]).toMatchObject({ reasonCode: "deletion-failed" });
  });
});

describe("record-store.gauges (Infra R-01)", () => {
  it("carries counts, sizes, the cleanup age and the clock offset only", async () => {
    const w = world();
    await w.seed(3);
    w.advance(RECORD_RETENTION_MS + 2 * 60 * 60 * 1000);
    jest.spyOn(w.store, "deleteDueRecords").mockResolvedValueOnce({ ok: true, value: 0 });
    await w.job.run();
    const [gauges] = lines("record-store.gauges");
    expect(gauges).toEqual({
      level: "info",
      time: expect.any(String),
      event: "record-store.gauges",
      step: "consented-record-deletion",
      pastDue5m: 3,
      pastDue1h: 3,
      storeBytes: expect.any(Number),
      recordCount: 3,
      groupRowCount: 3,
      cleanupAgeHours: 0,
      clockOffsetSeconds: 0,
    });
    expect(JSON.stringify(gauges)).not.toMatch(/Sunrise|recordId|storedHour|deleteBy/);
  });

  it("reports a non-zero clock offset", async () => {
    const w = world();
    w.store.setClockOffset(120);
    await w.job.run();
    expect(lines("record-store.gauges")[0]).toMatchObject({ clockOffsetSeconds: 120 });
  });

  it("leaves out a gauge whose read failed and still answers the run", async () => {
    const w = world((op) =>
      op === "storeSize" || op === "upkeep" ? "STORE_UNAVAILABLE" : undefined,
    );
    expect(await w.job.run()).toEqual({ ok: true, value: { processed: 0 } });
    const [gauges] = lines("record-store.gauges");
    expect(gauges).not.toHaveProperty("storeBytes");
    expect(gauges).not.toHaveProperty("cleanupAgeHours");
    expect(gauges).toMatchObject({ pastDue5m: 0, clockOffsetSeconds: 0 });
  });
});

describe("the job through the contracts job runner (S18, S21, S22)", () => {
  it("S18: a restarted worker runs at once with no missed alert and catches up", async () => {
    const w = world();
    await w.seed(5);
    w.advance(RECORD_RETENTION_MS + 6 * 60 * 60 * 1000);
    const runner = new JobRunner();
    runner.register(w.job);
    const outcomes = await runner.runDue(w.clock.now());
    expect(outcomes[DELETION_JOB_NAME]).toEqual({ status: "ran", processed: 5 });
    expect(logs.alerts()).toEqual([]);
  });

  it("S21: a tick 5 ms early does not run; the next tick does", async () => {
    const w = world();
    const runner = new JobRunner();
    runner.register(w.job);
    await runner.runDue(w.clock.now());
    w.advance(60_000 - 5);
    expect(await runner.runDue(w.clock.now())).toEqual({});
    w.advance(15_000);
    expect(await runner.runDue(w.clock.now())).toEqual({
      [DELETION_JOB_NAME]: { status: "ran", processed: 0 },
    });
    expect(logs.alerts()).toEqual([]);
  });

  it("S22: a stalled tick raises alert.scheduled-job-missed", async () => {
    const w = world();
    const runner = new JobRunner();
    runner.register(w.job);
    await runner.runDue(w.clock.now());
    w.advance(2 * 60_000);
    await runner.runDue(w.clock.now());
    expect(logs.alerts()).toEqual([
      expect.objectContaining({
        event: "alert.scheduled-job-missed",
        step: "consented-record-deletion",
      }),
    ]);
  });
});
