// case-processing code-generation Step 25: the job events and the two session milestones
// (NFR18.1, NFR18.4; observability-design sections 1, 2, 5 and 7). Synthetic jobs only; every log
// line is checked for the closed fields and for the absence of session, file and page IDs.
import { setLogDestination } from "@/contracts/server/log/logger";
import { newId } from "@/contracts/server/ids/newId";
import type { JobId, SessionId } from "@/contracts/types/ids";
import type {
  ProcessingJobRecord,
  SessionProcessingRecord,
} from "@/units/case-processing/model/records";
import { retryJob } from "@/units/case-processing/operations/retryJob";
import {
  alertBuildStepFailed,
  logClaimed,
  logJobEnd,
  logQueued,
  logResumed,
  logStepDone,
  logStepFailed,
  sinceLatestEntry,
} from "@/units/case-processing/telemetry/events";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import {
  billKindOf,
  logMilestones,
  milestoneMs,
} from "@/units/case-processing/telemetry/milestones";
import { executorHarness } from "../executor/harness";
import { newSession } from "../support";

let logged: string[];
beforeEach(() => {
  registerCaseProcessingLogValues();
  logged = [];
  setLogDestination({ write: (line: string) => void logged.push(line) });
});
afterEach(() => {
  setLogDestination(undefined);
  jest.useRealTimers();
});
const lines = (name: string) =>
  logged.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === name);

const jobId = () => newId("JobId") as JobId;
function jobOf(over: Partial<ProcessingJobRecord> = {}): ProcessingJobRecord {
  return {
    jobId: jobId(),
    sessionId: newSession(),
    kind: "first",
    state: "running",
    fromStep: "read",
    queuedAt: 1_000,
    ...over,
  } as ProcessingJobRecord;
}
function processingOf(over: Partial<SessionProcessingRecord> = {}): SessionProcessingRecord {
  return {
    sessionId: newSession() as SessionId,
    rulesFromFallback: false,
    photoPagesSeen: false,
    revision: 1,
    createdAt: 10_000,
    idleMs: 0,
    ...over,
  };
}

describe("job events", () => {
  it("measures the wait from requeuedAt, else queuedAt (R-21)", () => {
    expect(sinceLatestEntry({ queuedAt: 1_000 }, 4_000)).toBe(3_000);
    expect(sinceLatestEntry({ queuedAt: 1_000, requeuedAt: 3_500 }, 4_000)).toBe(500);
    expect(sinceLatestEntry({}, 4_000)).toBeUndefined();
    expect(sinceLatestEntry({ queuedAt: 5_000 }, 4_000)).toBe(0);
  });

  it("logs job.claimed with the wait since the latest queue entry", () => {
    const job = jobOf({ queuedAt: 1_000, requeuedAt: 2_000 });
    logClaimed(job, 2_750);
    expect(lines("job.claimed")).toEqual([
      expect.objectContaining({ jobId: job.jobId, durationMs: 750 }),
    ]);
  });

  it("logs job.queued and job.resumed with the job ID only", () => {
    const id = jobId();
    logQueued(id);
    logResumed(id);
    for (const name of ["job.queued", "job.resumed"]) {
      const [line] = lines(name);
      expect(line).toMatchObject({ jobId: id });
      expect(Object.keys(line!).sort()).toEqual(["event", "jobId", "level", "time"]);
    }
  });

  it("logs step-done and step-failed with step, duration and reason", () => {
    const id = jobId();
    logStepDone(id, "read", 1_200);
    logStepFailed(id, "checks", 60_000, "STEP_TIMEOUT");
    expect(lines("job.step-done")[0]).toMatchObject({ jobId: id, step: "read", durationMs: 1_200 });
    expect(lines("job.step-failed")[0]).toMatchObject({
      step: "checks",
      durationMs: 60_000,
      reasonCode: "STEP_TIMEOUT",
    });
  });

  it("sends job.completed with jobKind, fromStep and the duration from the latest entry", () => {
    const job = jobOf({ kind: "follow-up", fromStep: "bill-model", queuedAt: 1_000 });
    logJobEnd(job, { kind: "completed" }, 31_000);
    expect(lines("job.completed")[0]).toMatchObject({
      jobId: job.jobId,
      jobKind: "follow-up",
      fromStep: "bill-model",
      durationMs: 30_000,
    });
  });

  it("sends job.failed, job.timed-out and job.cancelled with their reason codes", () => {
    logJobEnd(jobOf(), { kind: "failed", code: "RULES_UNAVAILABLE" }, 2_000);
    logJobEnd(jobOf(), { kind: "timed-out" }, 2_000);
    logJobEnd(jobOf(), { kind: "cancelled" }, 2_000);
    logJobEnd(jobOf(), { kind: "cancelled", code: "SESSION_INVALID" }, 2_000);
    expect(lines("job.failed")[0]).toMatchObject({ reasonCode: "RULES_UNAVAILABLE" });
    expect(lines("job.timed-out")[0]).toMatchObject({ reasonCode: "JOB_TIMEOUT" });
    const cancelled = lines("job.cancelled");
    expect(cancelled[0]!.reasonCode).toBeUndefined();
    expect(cancelled[1]).toMatchObject({ reasonCode: "SESSION_INVALID" });
  });

  it("raises the build alert for the findings and report steps only", () => {
    alertBuildStepFailed("findings", "STEP_TIMEOUT");
    alertBuildStepFailed("report", "STEP_FAILED");
    alertBuildStepFailed("checks", "STEP_FAILED");
    const alerts = logged.filter((l) => l.includes("alert.case-processing.build-step-failed"));
    expect(alerts).toHaveLength(2);
  });
});

describe("session milestones", () => {
  it("answers photo once photographed pages were seen, otherwise typed", () => {
    expect(billKindOf({ photoPagesSeen: true })).toBe("photo");
    expect(billKindOf({ photoPagesSeen: false })).toBe("typed");
  });

  it("measures readyAt - createdAt - idleMs, never below zero", () => {
    expect(milestoneMs({ createdAt: 10_000, idleMs: 2_000 }, 50_000)).toBe(38_000);
    expect(milestoneMs({ createdAt: 10_000, idleMs: 90_000 }, 50_000)).toBe(0);
  });

  it("logs only the milestones the job end set, with no ID at all", () => {
    logMilestones(
      processingOf({ photoPagesSeen: true }),
      { firstLook: true, report: false },
      40_000,
    );
    expect(lines("job.first-look")).toEqual([
      expect.objectContaining({ durationMs: 30_000, billKind: "photo" }),
    ]);
    expect(lines("job.report-ready")).toHaveLength(0);
    expect(lines("job.first-look")[0]!.jobId).toBeUndefined();
  });

  it("sends each milestone once per session across a follow-up job", async () => {
    jest.useFakeTimers();
    const h = executorHarness();
    await h.start();
    await h.runNext();
    await h.start("checks");
    await h.runNext();
    expect(lines("job.first-look")).toHaveLength(1);
    expect(lines("job.report-ready")).toHaveLength(1);
    expect(lines("job.completed")).toHaveLength(2);
  });

  it("sends job.first-look but not job.report-ready for a first-look run", async () => {
    jest.useFakeTimers();
    const h = executorHarness({ script: { purpose: "first-look" } });
    await h.start();
    await h.runNext();
    expect(lines("job.first-look")).toHaveLength(1);
    expect(lines("job.report-ready")).toHaveLength(0);
  });

  it("leaves a Retry wait out of the milestone time", async () => {
    jest.useFakeTimers();
    const h = executorHarness({ script: { fail: { runChecks: ["INTERNAL"] } } });
    await h.start();
    const failed = await h.runNext();
    const runTime = failed.finishedAt! - (await h.session()).processing!.createdAt;
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    const retried = await retryJob(h.operations, h.sessionId);
    expect(retried.ok).toBe(true);
    const done = await h.runNext();
    const [milestone] = lines("job.report-ready");
    const session = await h.session();
    expect(session.processing!.idleMs).toBeGreaterThanOrEqual(10 * 60_000);
    const secondRun = done.finishedAt! - done.queuedAt!;
    expect(milestone!.durationMs).toBe(
      session.processing!.reportReadyAt! -
        session.processing!.createdAt -
        session.processing!.idleMs,
    );
    expect(milestone!.durationMs as number).toBeLessThanOrEqual(runTime + secondRun);
  });

  it("logs no session, file or page ID on any job event of a full run", async () => {
    jest.useFakeTimers();
    const h = executorHarness();
    await h.start();
    await h.runNext();
    const text = logged.join("\n");
    expect(text).not.toContain(h.sessionId);
    expect(text).not.toContain(h.fileId);
    for (const page of h.pages) expect(text).not.toContain(page.pageId);
    expect(lines("job.step-done").map((l) => l.step)).toEqual([
      "read",
      "bill-model",
      "checks",
      "findings",
      "report",
    ]);
  });
});
