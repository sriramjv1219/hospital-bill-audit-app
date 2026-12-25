// case-processing speed and capacity tests (code-generation Step 52; cicd-pipeline stage 6;
// NFR1.1 to NFR1.6, NFR2.1, NFR14.1, NFR14.2, NFR14.4, NFR14.6). Worker cores on the throwaway
// PostgreSQL store with stub steps timed like the real ones, at the time scale (0.1 by default), and
// synthetic bills only. Figures go to `perf-results/case-processing.json`.
//
// These are the basic forms of the Build and Test runs. Their figures are meaningful only on the
// chosen worker host in a test environment with the real reader: here the stubs stand in for the
// other units, and at 1/10 scale the store's real latency weighs ten times more than it would.
//   npm run test:db:up
//   APP_BUILD_PROFILE=test CASE_PROCESSING_TIME_SCALE=0.1 \
//     npx jest -c jest.case-processing-perf.config.ts tests/perf/case-processing
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SessionId } from "@/contracts/types/ids";
import { cancel } from "@/units/case-processing/operations/cancel";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { isPreparing } from "@/units/case-processing/operations/isPreparing";
import { progress } from "@/units/case-processing/operations/progress";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import { startJob } from "@/units/case-processing/operations/startJob";
import { Gauges } from "@/units/case-processing/worker/gauges";
import { newId } from "@/contracts/server/ids/newId";
import { describeDb } from "../../db/case-processing/cpDbHarness";
import { captureEvents, pct, perfRig, SCALE, syntheticPages, type PerfRig } from "./perfHarness";

const RESULTS = path.resolve(__dirname, "../../../perf-results/case-processing.json");
const MIN = 60_000;
/** The busy hour at 10 times pilot volume: about 55 first runs an hour (NFR14.1). */
const BUSY_HOUR_GAP_MS = 3_600_000 / 55;
/** The scripted wait before the family confirms details; not counted (NFR1.1). */
const CONFIRM_DELAY_MS = 2 * MIN;

const unscale = (ms: number) => Math.round(ms / SCALE);
const sleepUnscaled = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms * SCALE));
const figures: Record<string, unknown> = { timeScale: SCALE, recordedAt: new Date().toISOString() };

function record(name: string, value: unknown): void {
  figures[name] = value;
  mkdirSync(path.dirname(RESULTS), { recursive: true });
  let previous: Record<string, unknown> = {};
  try {
    previous = JSON.parse(readFileSync(RESULTS, "utf8")) as Record<string, unknown>;
  } catch {
    previous = {};
  }
  writeFileSync(RESULTS, `${JSON.stringify({ ...previous, ...figures }, null, 2)}\n`);
}

const durations = (lines: Record<string, unknown>[]) =>
  lines.map((l) => unscale(Number(l.durationMs)));

/** One family's check: the first run, then two follow-ups from checks after the confirm delay. */
async function familyCheck(rig: PerfRig, photographed: boolean): Promise<void> {
  const sessionId = await rig.check(syntheticPages(15, photographed ? "image" : "pdf"));
  await rig.settled(sessionId);
  for (let n = 0; n < 2; n += 1) {
    await sleepUnscaled(CONFIRM_DELAY_MS);
    const started = await startJob(rig.context, { sessionId, from: "checks" });
    if (!started.ok) throw new Error(`follow-up failed: ${started.error.code}`);
    await rig.settled(sessionId);
  }
}

/** Families arriving every `gapMs` (unscaled), every fifth photographed. */
async function load(rig: PerfRig, families: number, gapMs: number): Promise<void> {
  const running: Promise<void>[] = [];
  for (let i = 0; i < families; i += 1) {
    running.push(familyCheck(rig, i % 5 === 4));
    if (i < families - 1) await sleepUnscaled(gapMs);
  }
  await Promise.all(running);
}

describeDb("case-processing speed and capacity (Build and Test basic forms)", () => {
  let events: ReturnType<typeof captureEvents>;
  beforeEach(() => {
    events = captureEvents();
  });
  afterEach(() => {
    events.stop();
  });

  it("meets the first-look, full-report, queue-wait and follow-up targets at the NFR14.1 rate on two workers", async () => {
    const rig = await perfRig({ workers: 2 });
    try {
      rig.start();
      await load(rig, 12, BUSY_HOUR_GAP_MS);
    } finally {
      await rig.end();
    }
    const typed = durations(events.of("job.first-look", { billKind: "typed" }));
    const photo = durations(events.of("job.first-look", { billKind: "photo" }));
    const report = durations(events.of("job.report-ready"));
    const wait = durations(events.of("job.claimed"));
    const followUps = durations(
      events.of("job.completed", { jobKind: "follow-up", fromStep: "checks" }),
    );
    const result = {
      families: 12,
      firstLookTypedP90Ms: pct(typed, 0.9),
      firstLookPhotoP90Ms: pct(photo, 0.9),
      fullReportP90Ms: pct(report, 0.9),
      queueWaitP90Ms: pct(wait, 0.9),
      followUpFromChecksP90Ms: pct(followUps, 0.9),
    };
    record("nfr14_1_load_two_workers", result);
    expect(typed.length + photo.length).toBe(12);
    expect(report).toHaveLength(12);
    expect(followUps).toHaveLength(24);
    expect(result.firstLookTypedP90Ms).toBeLessThanOrEqual(5 * MIN);
    expect(result.firstLookPhotoP90Ms).toBeLessThanOrEqual(10 * MIN);
    expect(result.fullReportP90Ms).toBeLessThanOrEqual(15 * MIN);
    expect(result.queueWaitP90Ms).toBeLessThanOrEqual(30_000);
    expect(result.followUpFromChecksP90Ms).toBeLessThanOrEqual(60_000);
  });

  it("meets the 30 s queue-wait target with one worker at one third of the 10x load (NFR14.2)", async () => {
    const rig = await perfRig({ workers: 1 });
    try {
      rig.start();
      await load(rig, 4, BUSY_HOUR_GAP_MS * 3);
    } finally {
      await rig.end();
    }
    const wait = durations(events.of("job.claimed"));
    record("nfr14_2_one_worker_third_load", {
      families: 4,
      queueWaitP90Ms: pct(wait, 0.9),
      claims: wait.length,
    });
    expect(wait).toHaveLength(12);
    expect(pct(wait, 0.9)).toBeLessThanOrEqual(30_000);
  });

  it("adds at most 2 s of store time per job, and an idle worker notices a queued job within 5 s (NFR1.3)", async () => {
    const rig = await perfRig({ workers: 1, instant: true });
    const storeTimes: number[] = [];
    const notices: number[] = [];
    try {
      rig.start();
      for (let i = 0; i < 10; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, rig.settings.durations.claimLook * 1.5));
        const sessionId = await rig.check(syntheticPages(5, "pdf"));
        await rig.settled(sessionId);
        const view = await rig.store.readSession(sessionId);
        const job = view.ok ? view.value.jobs[0] : undefined;
        if (!job?.startedAt || !job.finishedAt) throw new Error("the job has no times");
        storeTimes.push(job.finishedAt - job.startedAt);
      }
    } finally {
      await rig.end();
    }
    for (const line of events.of("job.claimed")) notices.push(Number(line.durationMs));
    const result = {
      storeTimeP95Ms: pct(storeTimes, 0.95),
      noticeP95RealMs: pct(notices, 0.95),
      claimLookScaledMs: rig.settings.durations.claimLook,
    };
    record("nfr1_3_store_time_and_notice", result);
    expect(result.storeTimeP95Ms).toBeLessThanOrEqual(2_000);
    // The claim look is 5 s, scaled; the store's real time is allowed on top of it.
    expect(result.noticeP95RealMs).toBeLessThanOrEqual(rig.settings.durations.claimLook + 250);
  });

  it("reads two 60-page typed jobs on one worker within budget, and a typed and a photographed 30-page job side by side (NFR1.6)", async () => {
    const rig = await perfRig({ workers: 1 });
    const sessions: SessionId[] = [];
    try {
      rig.start();
      sessions.push(await rig.check(syntheticPages(60, "pdf")));
      sessions.push(await rig.check(syntheticPages(60, "pdf")));
      await Promise.all(sessions.map((s) => rig.settled(s)));
      sessions.push(await rig.check(syntheticPages(30, "pdf")));
      sessions.push(await rig.check(syntheticPages(30, "image")));
      await Promise.all(sessions.slice(2).map((s) => rig.settled(s)));
      for (const sessionId of sessions) {
        const view = await rig.store.readSession(sessionId);
        const job = view.ok ? view.value.jobs[0] : undefined;
        expect(job?.state).toBe("completed");
        expect(job?.failedPages).toBe(0);
      }
    } finally {
      await rig.end();
    }
    const reads = durations(events.of("job.step-done", { step: "read" }));
    record("nfr1_6_large_bills_one_worker", { readStepMs: reads });
    expect(reads).toHaveLength(4);
    expect(reads[0]).toBeLessThanOrEqual(240_000);
    // R-16: the second job's read budget starts only when it can have all six readers, that is
    // when the first job's reading ends, so its step lasts the first read plus its own budget at
    // most (the NFR Design worst case: two typed 60-page bills give an 8-minute first look). No
    // page of either job was recorded failed for lack of time (checked above).
    expect(reads[1]).toBeLessThanOrEqual(reads[0]! + 240_000);
    expect(Math.max(...reads.slice(2))).toBeLessThanOrEqual(480_000);
  });

  it("answers the operations within their response times (NFR1.4)", async () => {
    const rig = await perfRig({ workers: 0, instant: true });
    const timesOf: Record<string, number[]> = {};
    const time = async (name: string, call: () => Promise<unknown>) => {
      const at = performance.now();
      await call();
      (timesOf[name] ??= []).push(performance.now() - at);
    };
    try {
      for (let i = 0; i < 40; i += 1) {
        const sessionId = newId("SessionId") as SessionId;
        rig.stubs.give(sessionId, syntheticPages(15, "pdf"));
        await time("startJob", () => startJob(rig.context, { sessionId, from: "read" }));
        await time("progress", () => progress(rig.context, sessionId));
        await time("isPreparing", () => isPreparing(rig.context, sessionId));
        await time("cancel", () => cancel(rig.context, sessionId));
        await time("retryJob", () => retryJob(rig.context, sessionId));
        await time("deleteSessionData", () => deleteSessionData(rig.context, sessionId));
      }
    } finally {
      await rig.end();
    }
    const p95 = Object.fromEntries(
      Object.entries(timesOf).map(([k, v]) => [k, Math.round(pct(v, 0.95))]),
    );
    record("nfr1_4_operation_p95_ms", p95);
    for (const name of ["progress", "isPreparing", "cancel"])
      expect(p95[name]).toBeLessThanOrEqual(200);
    for (const name of ["startJob", "retryJob"]) expect(p95[name]).toBeLessThanOrEqual(1_000);
    expect(p95.deleteSessionData).toBeLessThanOrEqual(2_000);
  });

  it("runs 20 jobs queued at once on two workers in arrival order, none lost or stuck, and raises the queue-age alert (NFR14.4)", async () => {
    const rig = await perfRig({ workers: 2 });
    const sessions: SessionId[] = [];
    const gauges = new Gauges({ store: rig.store, settings: rig.settings, holder: "w-perf-1" });
    try {
      for (let i = 0; i < 20; i += 1) sessions.push(await rig.check(syntheticPages(5, "pdf")));
      await gauges.start();
      rig.start();
      await Promise.all(sessions.map((s) => rig.settled(s)));
    } finally {
      gauges.stop();
      await rig.end();
    }
    const claimedOrder = events.of("job.claimed").map((l) => l.jobId);
    const queuedOrder: unknown[] = [];
    for (const line of events.of("job.queued")) queuedOrder.push(line.jobId);
    const ends = events.lines.filter((l) =>
      ["job.completed", "job.failed", "job.timed-out", "job.cancelled"].includes(String(l.event)),
    );
    record("nfr14_4_stress", {
      jobs: 20,
      completed: ends.filter((l) => l.event === "job.completed").length,
      queueAgeAlerts: events.of("alert.case-processing.queue-age").length,
    });
    // Arrival order: with four slots claiming at once, a job is never claimed more than three
    // places away from its place in the queue, and every job is claimed exactly once.
    expect([...claimedOrder].sort()).toEqual([...queuedOrder].sort());
    expect(new Set(claimedOrder).size).toBe(20);
    for (const [rank, jobId] of claimedOrder.entries())
      expect(Math.abs(rank - queuedOrder.indexOf(jobId))).toBeLessThan(4);
    expect(ends).toHaveLength(20);
    expect(ends.every((l) => l.event === "job.completed")).toBe(true);
    expect(events.of("alert.case-processing.queue-age").length).toBeGreaterThan(0);
  });

  it("lets 50 sessions with 10 changes each at once through with under 1% second tries, none exhausted (NFR14.6)", async () => {
    let attempts = 0;
    let secondTries = 0;
    const rig = await perfRig({
      workers: 0,
      instant: true,
      hooks: {
        beforeWrite: async (_sessionId, attempt) => {
          attempts += 1;
          if (attempt > 1) secondTries += 1;
        },
      },
    });
    let answers: { ok: boolean }[] = [];
    try {
      const sessions = Array.from({ length: 50 }, () => newId("SessionId") as SessionId);
      for (const sessionId of sessions) {
        rig.stubs.give(sessionId, syntheticPages(3, "pdf"));
        const first = await startJob(rig.context, { sessionId, from: "read" });
        expect(first.ok).toBe(true);
      }
      attempts = 0;
      secondTries = 0;
      answers = await Promise.all(
        sessions.flatMap((sessionId) =>
          Array.from({ length: 10 }, (_, n) =>
            startJob(rig.context, { sessionId, from: n % 2 === 0 ? "bill-model" : "checks" }),
          ),
        ),
      );
    } finally {
      await rig.end();
    }
    record("nfr14_6_concurrency", { changes: 500, writes: attempts, secondTries });
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(secondTries / 500).toBeLessThan(0.01);
  });
});
