// Step 41: the multi-process reliability tests at the 1/10 time scale (reliability-design sections 3,
// 5, 8 and 9; NFR1.5, NFR3.2 to NFR3.9, NFR8.3, NFR8.4, NFR14.2, NFR14.4; BR2.4, BR5.1 to BR5.3,
// BR7.1). The app side runs in this process on the cp_operations pool; every worker is its own Node
// process (processHarness.ts) and is killed with SIGKILL or drained with SIGTERM. A database of its
// own; synthetic sessions, files and pages only.
import type { JobId, PageId, SessionId } from "@/contracts/types/ids";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import {
  createProcessHarness,
  waitFor,
  type CallName,
  type CallRecord,
  type ProcessHarness,
  type WorkerProcess,
} from "./processHarness";
import { createTestStore, emptyTables } from "./pgStoreHarness";

jest.setTimeout(180_000);

/** The scaled lease (45 s) plus one lease check (30 s): the resume bound of NFR3.3, at 1/10. */
const RESUME_BOUND_MS = 7_500;

describeDb("case-processing with the app and workers as separate processes", () => {
  let db: CpTestDatabase;
  let h: ProcessHarness;

  beforeAll(async () => {
    db = await createCpTestDatabase();
    h = await createProcessHarness(db);
  });
  afterEach(async () => {
    await h.killAll();
    h.world.reset();
    await emptyTables(db);
  });
  afterAll(async () => {
    await h.close();
    await db.drop();
  });

  const ofSession = (sessionId: SessionId) => (record: CallRecord) =>
    record.input.sessionId === sessionId;

  /** Holds the session's next call at `name`, kills the worker making it, then lets the call go. */
  async function killAt(
    name: CallName,
    sessionId: SessionId,
  ): Promise<{ worker: WorkerProcess; held: CallRecord }> {
    const pause = h.world.pause(name, ofSession(sessionId));
    const held = await pause.reached;
    const worker = h.worker(held.worker);
    await worker.kill();
    pause.release();
    return { worker, held };
  }

  const readsAtMostOnce = (pages: readonly { pageId: PageId }[]) =>
    pages.every((p) => (h.world.reads.get(p.pageId) ?? 0) <= 1);

  it("deletion against a startJob held open after its marker check: no job or SessionProcessing row survives", async () => {
    await h.startWorker();
    const { sessionId } = h.world.addSession(1, 2);
    let reach!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const held = await createTestStore(db, {
      job: false,
      hooks: {
        beforeWrite: async () => {
          reach();
          await released;
        },
      },
    });
    try {
      const { startJob } = await import("@/units/case-processing/operations/startJob");
      const starting = startJob(
        { ...h.operations, store: held.store },
        { sessionId, from: "read" },
      );
      await reached;
      const deleting = h.deleteSession(sessionId);
      // The deletion waits for the session lock the start holds.
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();
      const [started, deleted] = await Promise.all([starting, deleting]);
      expect(deleted.ok).toBe(true);
      expect(started.ok || started.error.code === "SESSION_INVALID").toBe(true);
      expect(await h.rowsOf(sessionId)).toEqual({ jobs: 0, sessions: 0 });
      // A start after the deletion is refused by the closed-session marker.
      const late = await startJob(h.operations, { sessionId, from: "read" });
      expect(late.ok).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(await h.rowsOf(sessionId)).toEqual({ jobs: 0, sessions: 0 });
    } finally {
      await held.end();
    }
  });

  it.each<[string, CallName]>([
    ["read", "readPage"],
    ["bill-model", "buildBillModel"],
    ["checks", "runChecks"],
    ["findings", "buildFindings"],
    ["report", "buildReport"],
  ])(
    "[S12] killing the worker during the %s step with a second worker running: resumed once",
    async (_step, call) => {
      await h.startWorker();
      await h.startWorker();
      const { sessionId, pages, fileIds } = h.world.addSession(1, 3);
      const jobId = await h.start(sessionId);
      const { held } = await killAt(call, sessionId);
      const killedAt = Date.now();
      await waitFor(
        "the resume",
        async () => (await h.job(sessionId, jobId)).resumeCount === 1,
        RESUME_BOUND_MS + 2_000,
      );
      const resumedWithin = Date.now() - killedAt;
      const job = await h.settled(sessionId, jobId);
      expect(job.state).toBe("completed");
      expect(job.resumeCount).toBe(1);
      expect(resumedWithin).toBeLessThanOrEqual(RESUME_BOUND_MS);
      // The held call of the killed worker never reached the other unit.
      expect(held.answered).toBe(false);
      for (const fileId of fileIds) expect(h.world.released.get(fileId)).toBeGreaterThanOrEqual(1);
      if (call !== "readPage") expect(readsAtMostOnce(pages)).toBe(true);
    },
  );

  it("[S13] a second kill of the resumed job ends it failed INTERRUPTED", async () => {
    await h.startWorker();
    await h.startWorker();
    const { sessionId, fileIds } = h.world.addSession(1, 2);
    const jobId = await h.start(sessionId);
    await killAt("buildBillModel", sessionId);
    await h.startWorker();
    await killAt("buildBillModel", sessionId);
    const job = await h.settled(sessionId, jobId, 20_000);
    expect(job.state).toBe("failed");
    expect(job.failureCode).toBe("INTERRUPTED");
    expect(job.resumeCount).toBe(1);
    for (const fileId of fileIds) expect(h.world.released.get(fileId)).toBeGreaterThanOrEqual(1);
    const alerts = h.workers.flatMap((w) => w.events("alert.case-processing.job-interrupted"));
    expect(alerts).toHaveLength(1);
  });

  describe("kills around the release of the originals (NFR8.3; BR3.3)", () => {
    async function twoWorkers() {
      await h.startWorker();
      await h.startWorker();
    }

    async function expectReleasedAndDone(
      sessionId: SessionId,
      jobId: JobId,
      session: { fileIds: readonly string[]; pages: readonly { pageId: PageId }[] },
    ) {
      const job = await h.settled(sessionId, jobId, 30_000);
      expect(job.state).toBe("completed");
      expect(job.originalsReleased).toBe(true);
      expect(job.releaseMarker).toBe(false);
      for (const fileId of session.fileIds) {
        expect(h.world.released.get(fileId as never)).toBeGreaterThanOrEqual(1);
      }
      expect(readsAtMostOnce(session.pages)).toBe(true);
      return job;
    }

    it("killed during the record step (a refused result's retry): released, no page read twice", async () => {
      await twoWorkers();
      const session = h.world.addSession(1, 3);
      const target = session.pages[2]!.pageId;
      let refused = false;
      h.world.script.failWhen = (name, input) => {
        if (name !== "recordReadResults" || input.pageId !== target || refused) return undefined;
        refused = true;
        return "STORE_UNAVAILABLE";
      };
      const pause = h.world.pause("recordReadResults", (r) => r.input.pageId === target && refused);
      const jobId = await h.start(session.sessionId);
      const held = await pause.reached;
      const marked = await h.job(session.sessionId, jobId);
      expect(marked.releaseMarker).toBe(true);
      await h.worker(held.worker).kill();
      pause.release();
      await expectReleasedAndDone(session.sessionId, jobId, session);
    });

    it("killed during the first releaseOriginal: released by the takeover, no page read twice", async () => {
      await twoWorkers();
      const session = h.world.addSession(2, 2);
      const jobId = await h.start(session.sessionId);
      await killAt("releaseOriginal", session.sessionId);
      await expectReleasedAndDone(session.sessionId, jobId, session);
      expect(h.world.released.get(session.fileIds[0]!)).toBe(1);
    });

    it("killed between two files' releases: both released, no page read twice", async () => {
      await twoWorkers();
      const session = h.world.addSession(2, 2);
      const second = session.fileIds[1]!;
      const pause = h.world.pause("releaseOriginal", (r) => r.input.fileId === second);
      const jobId = await h.start(session.sessionId);
      const held = await pause.reached;
      expect(h.world.released.get(session.fileIds[0]!)).toBe(1);
      await h.worker(held.worker).kill();
      pause.release();
      await expectReleasedAndDone(session.sessionId, jobId, session);
    });

    it("killed right after the last release answered (around the end write): no page read twice", async () => {
      await twoWorkers();
      const session = h.world.addSession(1, 2);
      h.world.afterSend = (worker, record) => {
        if (record.name === "releaseOriginal") {
          delete h.world.afterSend;
          void worker.kill();
        }
      };
      const jobId = await h.start(session.sessionId);
      await expectReleasedAndDone(session.sessionId, jobId, session);
    });

    it("killed during the checks after a completed read: resumed from the checks, released once", async () => {
      await twoWorkers();
      const session = h.world.addSession(2, 2);
      const jobId = await h.start(session.sessionId);
      await killAt("runChecks", session.sessionId);
      const job = await expectReleasedAndDone(session.sessionId, jobId, session);
      expect(job.resumeCount).toBe(1);
      for (const fileId of session.fileIds) expect(h.world.released.get(fileId)).toBe(1);
      expect(h.world.callsOf("readPage", session.sessionId)).toHaveLength(4);
    });
  });

  describe("[S23] R-14: the marker written, the worker killed, then cancelled before the check", () => {
    it.each<[string, CallName]>([
      ["record", "recordReadResults"],
      ["release", "releaseOriginal"],
    ])(
      "killed during %s: no recordReadResults or releaseOriginal call, the job and its follow-up cancelled",
      async (_where, call) => {
        await h.startWorker();
        const session = h.world.addSession(1, 3);
        const target = session.pages[0]!.pageId;
        let refused = false;
        if (call === "recordReadResults") {
          h.world.script.failWhen = (name, input) => {
            if (name !== "recordReadResults" || input.pageId !== target || refused)
              return undefined;
            refused = true;
            return "STORE_UNAVAILABLE";
          };
        }
        const pause = h.world.pause(call, (r) =>
          call === "recordReadResults"
            ? r.input.pageId === target && refused
            : ofSession(session.sessionId)(r),
        );
        const jobId = await h.start(session.sessionId);
        const held = await pause.reached;
        // A change while the job runs is held behind it (BR2.9).
        const followUp = await h.start(session.sessionId, "checks");
        expect((await h.job(session.sessionId, followUp)).state).toBe("held");
        expect((await h.job(session.sessionId, jobId)).releaseMarker).toBe(true);
        await h.worker(held.worker).kill();
        pause.release();
        expect((await h.cancel(session.sessionId)).ok).toBe(true);
        const before = h.world.calls.filter(
          (c) => c.name === "recordReadResults" || c.name === "releaseOriginal",
        ).length;
        await h.startWorker();
        const job = await h.settled(session.sessionId, jobId, 20_000);
        expect(job.state).toBe("cancelled");
        expect((await h.job(session.sessionId, followUp)).state).toBe("cancelled");
        expect(
          h.world.calls.filter(
            (c) => c.name === "recordReadResults" || c.name === "releaseOriginal",
          ).length,
        ).toBe(before);
      },
    );
  });

  it("NFR8.4: a page whose result cannot be recorded is counted failed, retried once, its file released", async () => {
    await h.startWorker();
    const session = h.world.addSession(1, 3);
    const target = session.pages[1]!.pageId;
    let refused = false;
    h.world.script.failWhen = (name, input) => {
      if (name !== "recordReadResults" || input.pageId !== target || refused) return undefined;
      refused = true;
      return "STORE_UNAVAILABLE";
    };
    const jobId = await h.start(session.sessionId);
    const job = await h.settled(session.sessionId, jobId, 20_000);
    const tries = h.world.calls.filter(
      (c) => c.name === "recordReadResults" && c.input.pageId === target,
    );
    expect(tries).toHaveLength(2);
    expect(job.failedPages).toBe(1);
    expect(h.world.released.get(session.fileIds[0]!)).toBe(1);
    expect(job.originalsReleased).toBe(true);
  });

  it("NFR3.9: the store stops answering for 30 s (scaled) during a job: it stops without writing and resumes", async () => {
    await h.startWorker("near", { viaProxy: true });
    const session = h.world.addSession(1, 2);
    const pause = h.world.pause("buildBillModel", ofSession(session.sessionId));
    const jobId = await h.start(session.sessionId);
    const held = await pause.reached;
    expect(held.worker).toBe("near");
    await h.startWorker("far");
    const before = await h.job(session.sessionId, jobId);
    h.proxy!.outage(3_000);
    pause.release();
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    // Nothing the job wrote during the outage reached the store.
    const during = await h.job(session.sessionId, jobId);
    expect(during.steps).toEqual(before.steps);
    const job = await h.settled(session.sessionId, jobId, 30_000);
    expect(job.state).toBe("completed");
    expect(job.resumeCount).toBe(1);
    expect(readsAtMostOnce(session.pages)).toBe(true);
  });

  it("[S24] the drain with a second worker started first: the job completes with resumeCount 0 and a queue gauge every minute", async () => {
    const old = await h.startWorker("old");
    const session = h.world.addSession(1, 2);
    h.world.script.delayMs = { buildBillModel: 4_000, runChecks: 4_000, buildFindings: 2_000 };
    const pause = h.world.pause("buildBillModel", ofSession(session.sessionId));
    const jobId = await h.start(session.sessionId);
    await pause.reached;
    const fresh = await h.startWorker("new");
    const signalledAt = Date.now();
    const exiting = old.drain();
    pause.release();
    const job = await h.settled(session.sessionId, jobId, 30_000);
    const code = await exiting;
    expect(code).toBe(0);
    expect(old.drained).toBe(true);
    expect(job.state).toBe("completed");
    expect(job.resumeCount).toBe(0);
    const afterSignal = h.world.calls.filter((c) => c.at >= signalledAt);
    expect(afterSignal.every((c) => c.worker === "old")).toBe(true);
    // The queue gauge keeps coming while the old worker drains, and the new one sends its own.
    const times = [...old.events("case-processing.queue"), ...fresh.events("case-processing.queue")]
      .map((line) => Date.parse(String(line.time)))
      .filter((at) => at >= signalledAt - 6_000)
      .sort((a, b) => a - b);
    const gaps = times.slice(1).map((at, i) => at - times[i]!);
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(h.settings.durations.gauges);
    const oldGauges = old
      .events("case-processing.queue")
      .filter((line) => Date.parse(String(line.time)) > signalledAt);
    expect(oldGauges.length).toBeGreaterThanOrEqual(1);
    // The old worker deleted its heartbeat row on the way out.
    const { rows } = await h.admin.query(
      "SELECT worker_id FROM case_processing.worker_heartbeat WHERE worker_id = $1",
      [old.workerId],
    );
    expect(rows).toHaveLength(0);
  });

  it("[S4] three workers and 30 jobs queued at once: each runs once, in order, none over maxConcurrentJobs", async () => {
    const sessions = Array.from({ length: 30 }, () => h.world.addSession(1, 1));
    const jobs: [SessionId, JobId][] = [];
    for (const s of sessions) jobs.push([s.sessionId, await h.start(s.sessionId)]);
    h.world.script.delayMs = { readPage: 300 };
    await Promise.all([h.startWorker("a"), h.startWorker("b"), h.startWorker("c")]);
    const ended = await Promise.all(jobs.map(([sid, jid]) => h.settled(sid, jid, 90_000)));
    expect(ended.every((j) => j.state === "completed" && j.resumeCount === 0)).toBe(true);
    for (const s of sessions) {
      expect(h.world.callsOf("pagesToProcess", s.sessionId)).toHaveLength(1);
      expect(h.world.callsOf("buildReport", s.sessionId)).toHaveLength(1);
    }
    // Each worker claimed in queue order, and no job started while an earlier one waited long.
    const order = new Map(jobs.map(([sid], i) => [sid, i]));
    const workerOf = (sessionId: SessionId) =>
      h.world.callsOf("pagesToProcess", sessionId)[0]!.worker;
    for (const label of ["a", "b", "c"]) {
      const mine = ended
        .filter((job) => workerOf(job.sessionId) === label)
        .sort((x, y) => (x.startedAt ?? 0) - (y.startedAt ?? 0))
        .map((job) => order.get(job.sessionId)!);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine).toEqual([...mine].sort((x, y) => x - y));
    }
    const byStart = [...ended].sort((x, y) => (x.startedAt ?? 0) - (y.startedAt ?? 0));
    byStart.forEach((job, i) => {
      expect(Math.abs(order.get(job.sessionId)! - i)).toBeLessThanOrEqual(2);
    });
    // Never more than maxConcurrentJobs on one worker: from its first page call to its report.
    for (const label of ["a", "b", "c"]) {
      const spans = sessions
        .map((s) => {
          const first = h.world.callsOf("pagesToProcess", s.sessionId)[0]!;
          const last = h.world.callsOf("buildReport", s.sessionId)[0]!;
          return first.worker === label ? [first.at, last.endedAt ?? last.at] : undefined;
        })
        .filter((span): span is number[] => span !== undefined);
      for (const [start] of spans) {
        const running = spans.filter(([s, e]) => s! <= start! && start! < e!).length;
        expect(running).toBeLessThanOrEqual(h.settings.maxConcurrentJobs);
      }
    }
  });

  it("NFR14.4: 20 jobs on two workers, half of them held follow-ups: all final, none held left", async () => {
    await h.startWorker();
    await h.startWorker();
    h.world.script.delayMs = { readPage: 200 };
    const sessions = Array.from({ length: 10 }, () => h.world.addSession(1, 2));
    const jobs: [SessionId, JobId][] = [];
    for (const s of sessions) {
      jobs.push([s.sessionId, await h.start(s.sessionId)]);
      jobs.push([s.sessionId, await h.start(s.sessionId, "checks")]);
    }
    expect(new Set(jobs.map(([, j]) => j)).size).toBe(20);
    const ended = await Promise.all(jobs.map(([sid, jid]) => h.settled(sid, jid, 90_000)));
    expect(ended.every((j) => j.state === "completed")).toBe(true);
    const { rows } = await h.admin.query(
      "SELECT count(*)::int AS n FROM case_processing.processing_job WHERE state IN ('held', 'queued', 'running')",
    );
    expect(rows[0].n).toBe(0);
  });

  it("[S21] an hourly job running long: the one-minute job still runs every minute and processing goes on", async () => {
    const hourly = h.world.pause("scheduled", (c) => c.input.name === "cp-test-hourly");
    await h.startWorker("only", {
      scheduled: [
        { name: "cp-test-minute", intervalSeconds: 60 },
        { name: "cp-test-hourly", intervalSeconds: 3_600 },
      ],
    });
    const held = await hourly.reached;
    const session = h.world.addSession(1, 2);
    const jobId = await h.start(session.sessionId);
    expect((await h.settled(session.sessionId, jobId, 20_000)).state).toBe("completed");
    const tick = h.settings.durations.schedulerTick;
    await new Promise((resolve) => setTimeout(resolve, 2 * tick + 500));
    const minute = h.world
      .callsOf("scheduled")
      .filter((c) => c.input.name === "cp-test-minute" && c.at >= held.at);
    expect(minute.length).toBeGreaterThanOrEqual(2);
    expect(held.answered).toBe(false);
    hourly.release();
  });

  it("BR7.1: a failing registration at start-up stops the start and raises the alert", async () => {
    const worker = await h.startWorker("bad", {
      scheduled: [
        { name: "cp-test-minute", intervalSeconds: 60 },
        { name: "cp-test-too-fast", intervalSeconds: 30 },
      ],
    });
    expect(await worker.started).toBe("VALIDATION_FAILED");
    expect(await worker.exited).toBe(1);
    expect(worker.events("alert.case-processing.registration-failed")).toHaveLength(1);
    const { rows } = await h.admin.query(
      "SELECT registered_at FROM case_processing.worker_heartbeat WHERE worker_id = $1",
      [worker.workerId],
    );
    expect(rows.every((row) => row.registered_at === null)).toBe(true);
  });
});
