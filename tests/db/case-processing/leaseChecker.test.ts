// Step 41: the lease check and the release task across processes at the 1/10 time scale (W10;
// BR5.2; NFR3.3, NFR3.4, NFR8.3; Infrastructure Design R-14, R-15; review R-13 handled by Q2). The
// app side runs in this process; workers are separate processes, killed with SIGKILL. A database
// of its own; synthetic sessions, files and pages only.
import type { JobId, SessionId } from "@/contracts/types/ids";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import {
  createProcessHarness,
  waitFor,
  type CallRecord,
  type ProcessHarness,
} from "./processHarness";
import { emptyTables } from "./pgStoreHarness";

jest.setTimeout(180_000);

/** The scaled lease (45 s) plus one lease check (30 s): the resume bound of NFR3.3, at 1/10. */
const RESUME_BOUND_MS = 7_500;

describeDb("the lease check and release tasks with workers as separate processes", () => {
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
  const releasesOf = (sessionId: SessionId, worker?: string) =>
    h.world
      .callsOf("releaseOriginal", sessionId)
      .filter((c) => worker === undefined || c.worker === worker);

  /** Moves a job's start back past its 15-minute limit (scaled), as a long-running job would be. */
  async function pastJobLimit(jobId: JobId, recordedEnd?: "timed-out") {
    const seconds = (h.settings.durations.jobLimit + 10_000) / 1000;
    await h.admin.query(
      `UPDATE case_processing.processing_job
          SET started_at = now() - make_interval(secs => $2)
              ${recordedEnd ? ", recorded_end = $3" : ""}
        WHERE job_id = $1`,
      recordedEnd ? [jobId, seconds, recordedEnd] : [jobId, seconds],
    );
  }

  it("[S14] a hung releaseOriginal: the task ends at its limit, a later check starts a new one, another lost job resumes meanwhile; past 15 minutes after a try it is ended without another (Q2)", async () => {
    const first = await h.startWorker("first");
    const hung = h.world.addSession(1, 2);
    const lost = h.world.addSession(1, 2);
    const atRelease = h.world.pause("releaseOriginal", ofSession(hung.sessionId));
    const atModel = h.world.pause("buildBillModel", ofSession(lost.sessionId));
    const hungJob = await h.start(hung.sessionId);
    const lostJob = await h.start(lost.sessionId);
    await Promise.all([atRelease.reached, atModel.reached]);
    await h.startWorker("second");
    h.world.script.hang.add("releaseOriginal");
    await first.kill();
    const killedAt = Date.now();
    atRelease.release();
    atModel.release();

    // The other lost job is resumed within the bound while the release task hangs.
    await waitFor(
      "the lost job's resume",
      async () => (await h.job(lost.sessionId, lostJob)).resumeCount === 1,
      RESUME_BOUND_MS + 2_000,
    );
    expect(Date.now() - killedAt).toBeLessThanOrEqual(RESUME_BOUND_MS);
    expect((await h.settled(lost.sessionId, lostJob, 20_000)).state).toBe("completed");

    // The first task hangs to its limit, then a later check hands the job to a new task.
    await waitFor(
      "a second release try",
      () => releasesOf(hung.sessionId, "second").length >= 2,
      30_000,
    );
    const [one, two] = releasesOf(hung.sessionId, "second");
    expect(two!.at - one!.at).toBeGreaterThanOrEqual(h.settings.durations.releaseTaskLimit);
    const second = h.worker("second");
    expect(
      second.events("job.step-failed").filter((line) => line.step === "release-original").length,
    ).toBeGreaterThanOrEqual(1);
    const marked = await h.job(hung.sessionId, hungJob);
    expect(marked.state).toBe("running");
    expect(marked.releaseMarker).toBe(true);

    // Past the job's limit after a try: the next check ends it, with no other try.
    await pastJobLimit(hungJob);
    const ended = await h.settled(hung.sessionId, hungJob, 30_000);
    expect(ended.state).toBe("timed-out");
    expect(ended.releaseMarker).toBe(false);
    const tries = releasesOf(hung.sessionId).length;
    await new Promise((resolve) => setTimeout(resolve, 2 * h.settings.durations.leaseCheck));
    expect(releasesOf(hung.sessionId)).toHaveLength(tries);
  });

  it("Q2: a timed-out marked job past its 15 minutes still gets its one release try", async () => {
    const first = await h.startWorker("first");
    const session = h.world.addSession(1, 2);
    const atRelease = h.world.pause("releaseOriginal", ofSession(session.sessionId));
    const jobId = await h.start(session.sessionId);
    await atRelease.reached;
    await first.kill();
    atRelease.release();
    await pastJobLimit(jobId, "timed-out");
    await h.startWorker("second");
    const ended = await h.settled(session.sessionId, jobId, 20_000);
    expect(ended.state).toBe("timed-out");
    const tries = releasesOf(session.sessionId, "second");
    expect(tries).toHaveLength(1);
    expect(tries[0]!.answered).toBe(true);
    expect(h.world.released.get(session.fileIds[0]!)).toBe(1);
    expect(ended.originalsReleased).toBe(true);
  });

  it("two lease checkers with slow release calls: one takeover, one release call per file", async () => {
    const first = await h.startWorker("first");
    const session = h.world.addSession(2, 1);
    const atRelease = h.world.pause("releaseOriginal", ofSession(session.sessionId));
    const jobId = await h.start(session.sessionId);
    await atRelease.reached;
    await Promise.all([h.startWorker("b"), h.startWorker("c")]);
    h.world.script.delayMs = { releaseOriginal: 2_000 };
    await first.kill();
    const killedAt = Date.now();
    atRelease.release();
    const ended = await h.settled(session.sessionId, jobId, 30_000);
    expect(ended.state).toBe("completed");
    expect(ended.resumeCount).toBe(1);
    const after = releasesOf(session.sessionId).filter((c) => c.at >= killedAt);
    expect(after).toHaveLength(2);
    expect(new Set(after.map((c) => c.worker)).size).toBe(1);
    // One call per file from the one takeover (a file the killed worker released is asked again,
    // which document-intake answers by its state).
    expect(new Set(after.map((c) => c.input.fileId))).toEqual(new Set(session.fileIds));
    for (const fileId of session.fileIds) {
      expect(h.world.released.get(fileId)).toBeGreaterThanOrEqual(1);
    }
    const resumed = h.workers.flatMap((w) =>
      w.events("job.resumed").filter((line) => line.jobId === jobId),
    );
    expect(resumed).toHaveLength(1);
  });

  it("[S23] the lease check of a job asked to stop ends it cancelled without any release call (R-14)", async () => {
    const first = await h.startWorker("first");
    const session = h.world.addSession(1, 2);
    const atRelease = h.world.pause("releaseOriginal", ofSession(session.sessionId));
    const jobId = await h.start(session.sessionId);
    await atRelease.reached;
    await first.kill();
    atRelease.release();
    expect((await h.cancel(session.sessionId)).ok).toBe(true);
    await h.startWorker("second");
    const ended = await h.settled(session.sessionId, jobId, 20_000);
    expect(ended.state).toBe("cancelled");
    expect(releasesOf(session.sessionId, "second")).toHaveLength(0);
    expect(
      h.world.callsOf("recordReadResults", session.sessionId).every((c) => c.worker === "first"),
    ).toBe(true);
  });
});
