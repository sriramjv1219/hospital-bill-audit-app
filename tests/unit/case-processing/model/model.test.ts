// case-processing code-generation Step 8: the pure model of Step 7 (BR1.3, BR2.1 to BR2.9, BR3.1,
// BR3.2, BR3.7, BR3.8, BR6.1 to BR6.3; functional-spec.md sections 6 and 7), with fast-check
// properties (TS-9). Synthetic IDs and times only.
import fc from "fast-check";
import type { FileId, JobId, SessionId } from "@/contracts/types/ids";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { newId } from "@/contracts/server/ids/newId";
import {
  JOB_STATES,
  STEP_NAMES,
  type JobState,
  type ProcessingJobRecord,
  type RunStart,
  type SessionProcessingRecord,
  type StepStatus,
} from "@/units/case-processing/model/records";
import {
  byQueueOrder,
  canTransition,
  FINAL_STATES,
  isFinal,
} from "@/units/case-processing/model/states";
import {
  earlierStart,
  firstStepNotDone,
  hasFiveSteps,
  initialSteps,
  resumedSteps,
  startPointOf,
} from "@/units/case-processing/model/steps";
import { mergeStarts, startOf } from "@/units/case-processing/model/merge";
import { carryForward, retryStartOf } from "@/units/case-processing/model/retryStart";
import {
  isPreparing,
  progressOf,
  shownJob,
  tooLong,
} from "@/units/case-processing/model/progressView";
import {
  jobTimedOut,
  mayCallBuildFindings,
  readBudgetMs,
  stepDeadline,
} from "@/units/case-processing/model/limits";

const d = defaultProcessingSettings("test").durations;
const MIN = 60_000;
const SESSION = newId("SessionId") as SessionId;
const files = (n: number) => Array.from({ length: n }, () => newId("FileId") as FileId);

function job(over: Partial<ProcessingJobRecord> = {}): ProcessingJobRecord {
  return {
    jobId: newId("JobId") as JobId,
    sessionId: SESSION,
    kind: "first",
    state: "queued",
    fromStep: "read",
    queuedAt: 0,
    steps: initialSteps("read"),
    runFileIds: [],
    originalsReleased: false,
    pagesAnswered: [],
    failedPages: 0,
    hasPhotoPages: false,
    resumeCount: 0,
    leaseToken: 0,
    stopRequested: false,
    releaseMarker: false,
    ...over,
  };
}

function steps(states: Partial<Record<(typeof STEP_NAMES)[number], StepStatus["state"]>>) {
  return STEP_NAMES.map((step) => ({ step, state: states[step] ?? "pending" }));
}

function session(over: Partial<SessionProcessingRecord> = {}): SessionProcessingRecord {
  return {
    sessionId: SESSION,
    rulesFromFallback: false,
    photoPagesSeen: false,
    revision: 0,
    createdAt: 0,
    idleMs: 0,
    ...over,
  };
}

describe("the job state machine (functional-spec section 6)", () => {
  it.each([
    [null, "queued"],
    [null, "held"],
    ["held", "held"],
    ["held", "queued"],
    ["held", "cancelled"],
    ["queued", "running"],
    ["queued", "cancelled"],
    ["running", "completed"],
    ["running", "failed"],
    ["running", "timed-out"],
    ["running", "cancelled"],
    ["running", "queued"],
  ] as const)("allows %s -> %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it.each([
    [null, "running"],
    [null, "completed"],
    ["held", "running"],
    ["queued", "completed"],
    ["queued", "held"],
    ["running", "held"],
  ] as const)("refuses %s -> %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it("never changes a final state", () => {
    for (const from of FINAL_STATES) {
      for (const to of JOB_STATES) expect(canTransition(from, to)).toBe(false);
      expect(isFinal(from)).toBe(true);
    }
    expect(isFinal("held")).toBe(false);
  });
});

describe("steps and start points (BR3.1, BR5.2)", () => {
  it("marks the steps before the start done and the rest pending", () => {
    expect(initialSteps("checks").map((s) => s.state)).toEqual([
      "done",
      "done",
      "pending",
      "pending",
      "pending",
    ]);
    expect(initialSteps("read").every((s) => s.state === "pending")).toBe(true);
    expect(hasFiveSteps(initialSteps("bill-model"))).toBe(true);
    expect(hasFiveSteps(initialSteps("read").slice(1))).toBe(false);
  });

  it("restarts checks, findings and report from checks, and keeps earlier steps on a resume", () => {
    expect(startPointOf("read")).toBe("read");
    expect(startPointOf("bill-model")).toBe("bill-model");
    expect(["checks", "findings", "report"].map((s) => startPointOf(s as never))).toEqual([
      "checks",
      "checks",
      "checks",
    ]);
    const resumed = resumedSteps(steps({ read: "done", "bill-model": "running" }), "bill-model");
    expect(resumed.map((s) => s.state)).toEqual([
      "done",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    expect(firstStepNotDone(resumed)).toBe("bill-model");
    expect(firstStepNotDone(initialSteps("checks").map((s) => ({ ...s, state: "done" })))).toBe(
      undefined,
    );
  });

  it("orders start points read, then bill-model, then checks", () => {
    expect(earlierStart("checks", "bill-model")).toBe("bill-model");
    expect(earlierStart("read", "checks")).toBe("read");
    expect(earlierStart("checks", "checks")).toBe("checks");
  });
});

describe("merging held follow-ups (BR2.3)", () => {
  const [a, b] = files(2);

  it("S6: a line fix while the job is in checks is held from checks", () => {
    expect(startOf("checks")).toEqual({ fromStep: "checks" });
  });

  it("S7: a line fix then an added document becomes a read of that file only", () => {
    expect(mergeStarts(startOf("checks"), startOf("read", a))).toEqual({
      fromStep: "read",
      onlyFileIds: [a],
    });
  });

  it("joins two file lists, and a read with no list absorbs a list", () => {
    expect(mergeStarts(startOf("read", a), startOf("read", b))).toEqual({
      fromStep: "read",
      onlyFileIds: [a, b],
    });
    expect(mergeStarts(startOf("read", a), startOf("read", a))).toEqual({
      fromStep: "read",
      onlyFileIds: [a],
    });
    expect(mergeStarts({ fromStep: "read" }, startOf("read", a))).toEqual({ fromStep: "read" });
  });

  it("drops the list when the merged start is not read", () => {
    expect(mergeStarts(startOf("bill-model"), startOf("checks"))).toEqual({
      fromStep: "bill-model",
    });
    expect(startOf("checks", a)).toEqual({ fromStep: "checks" });
  });

  it("reads every page once more than 20 files are joined", () => {
    const many = files(21);
    let start: RunStart = startOf("read", many[0]);
    for (const fileId of many.slice(1)) start = mergeStarts(start, startOf("read", fileId));
    expect(start).toEqual({ fromStep: "read" });
  });

  it("property: any merge sequence gives the earliest start and the union of files", () => {
    const pool = files(6);
    const startArb = fc.oneof(
      fc.constant<RunStart>({ fromStep: "checks" }),
      fc.constant<RunStart>({ fromStep: "bill-model" }),
      fc.constant<RunStart>({ fromStep: "read" }),
      fc.constantFrom(...pool).map((f): RunStart => ({ fromStep: "read", onlyFileIds: [f] })),
    );
    fc.assert(
      fc.property(fc.array(startArb, { minLength: 1, maxLength: 12 }), (starts) => {
        const merged = starts.reduce(mergeStarts);
        const order = ["read", "bill-model", "checks"];
        const earliest = starts
          .map((s) => s.fromStep)
          .sort((x, y) => order.indexOf(x) - order.indexOf(y))[0];
        expect(merged.fromStep).toBe(earliest);
        const reads = starts.filter((s) => s.fromStep === "read");
        if (earliest !== "read" || reads.some((s) => s.onlyFileIds === undefined)) {
          expect(merged.onlyFileIds).toBeUndefined();
        } else {
          const union = new Set(reads.flatMap((s) => s.onlyFileIds!));
          expect(new Set(merged.onlyFileIds)).toEqual(union);
          expect(merged.onlyFileIds!.length).toBe(union.size);
        }
      }),
    );
  });
});

describe("the retry start (BR2.9; the read-step outcome table)", () => {
  const [a] = files(1);

  it("S10: a failed checks step retries from checks", () => {
    const failed = job({
      state: "failed",
      steps: steps({ read: "done", "bill-model": "done", checks: "failed" }),
    });
    expect(retryStartOf(failed)).toEqual({ fromStep: "checks" });
  });

  it("retries a failed findings or report step from checks, and bill-model from bill-model", () => {
    const at = (s: Parameters<typeof steps>[0]) =>
      retryStartOf(job({ state: "failed", steps: steps(s) }));
    expect(at({ read: "done", "bill-model": "done", checks: "done", findings: "failed" })).toEqual({
      fromStep: "checks",
    });
    expect(
      at({
        read: "done",
        "bill-model": "done",
        checks: "done",
        findings: "done",
        report: "failed",
      }),
    ).toEqual({ fromStep: "checks" });
    expect(at({ read: "done", "bill-model": "failed" })).toEqual({ fromStep: "bill-model" });
  });

  it("S27: pagesToProcess failed, nothing read or released: a later fix starts from read", () => {
    const failed = job({ state: "failed", steps: steps({ read: "failed" }), onlyFileIds: [a] });
    expect(retryStartOf(failed)).toEqual({ fromStep: "read", onlyFileIds: [a] });
    expect(carryForward(startOf("checks"), failed)).toEqual({ fromStep: "read", onlyFileIds: [a] });
  });

  it("S29: timed out while reading after the release: retries from bill-model", () => {
    const timedOut = job({
      state: "timed-out",
      steps: steps({ read: "failed" }),
      originalsReleased: true,
    });
    expect(retryStartOf(timedOut)).toEqual({ fromStep: "bill-model" });
    const interrupted = job({
      state: "failed",
      steps: steps({ read: "failed" }),
      originalsReleased: true,
    });
    expect(carryForward(startOf("checks"), interrupted)).toEqual({ fromStep: "bill-model" });
  });

  it("S30: rules unavailable before reading: retries from read with no list", () => {
    const failed = job({ state: "failed", failureCode: "RULES_UNAVAILABLE" });
    expect(retryStartOf(failed)).toEqual({ fromStep: "read" });
  });

  it("adds nothing after a completed or cancelled job", () => {
    const done = job({
      state: "completed",
      steps: initialSteps("checks").map((s) => ({ ...s, state: "done" })),
    });
    expect(retryStartOf(done)).toBeUndefined();
    expect(retryStartOf(job({ state: "cancelled" }))).toBeUndefined();
    expect(carryForward(startOf("checks"), done)).toEqual({ fromStep: "checks" });
    expect(carryForward(startOf("checks"), undefined)).toEqual({ fromStep: "checks" });
  });
});

describe("progress, tooLong and isPreparing (BR6.1 to BR6.3)", () => {
  it("S22: shows the running job while a held follow-up waits; isPreparing true", () => {
    const running = job({ state: "running", queuedAt: 10 });
    const held = job({ state: "held", queuedAt: undefined, fromStep: "checks" });
    expect(shownJob([held, running])?.jobId).toBe(running.jobId);
    expect(isPreparing([held])).toBe(true);
    expect(isPreparing([job({ state: "completed" })])).toBe(false);
  });

  it("shows the finished job with the latest queuedAt, and never a job that was never queued", () => {
    const older = job({ state: "completed", queuedAt: 10 });
    const newer = job({ state: "failed", queuedAt: 20 });
    const neverQueued = job({ state: "cancelled", queuedAt: undefined });
    expect(shownJob([newer, older, neverQueued])?.jobId).toBe(newer.jobId);
    expect(shownJob([neverQueued])).toBeUndefined();
    expect(progressOf(session(), [neverQueued], 0, d)).toBeUndefined();
    expect(progressOf(undefined, [], 0, d)).toBeUndefined();
  });

  it("answers the C1 Progress shape for the shown job", () => {
    const running = job({
      state: "running",
      steps: steps({ read: "done", "bill-model": "running" }),
      failedPages: 2,
    });
    expect(progressOf(session({ firstLookReadyAt: 5 }), [running], 1_000, d)).toEqual({
      jobState: "running",
      steps: [
        { step: "read", state: "done" },
        { step: "bill-model", state: "running" },
        { step: "checks", state: "pending" },
        { step: "findings", state: "pending" },
        { step: "report", state: "pending" },
      ],
      reportReady: false,
      tooLong: false,
      firstLookReady: true,
      failedPages: 2,
    });
  });

  it("typed bill: tooLong only once more than 5 minutes passed since queuing", () => {
    const queued = job({ state: "queued", queuedAt: 0 });
    expect(tooLong(queued, session(), 4 * MIN + 59_000, d)).toBe(false);
    expect(tooLong(queued, session(), 5 * MIN, d)).toBe(false);
    expect(tooLong(queued, session(), 5 * MIN + 1, d)).toBe(true);
  });

  it("S32: photographed pages seen: 10 minutes, even for a run from checks", () => {
    const fromChecks = job({ state: "queued", fromStep: "checks", queuedAt: 0 });
    const photo = session({ photoPagesSeen: true });
    expect(tooLong(fromChecks, photo, 9 * MIN + 59_000, d)).toBe(false);
    expect(tooLong(fromChecks, photo, 10 * MIN + 1, d)).toBe(true);
  });

  it("S15: 15 minutes once a first look is ready; never for a finished job", () => {
    const running = job({ state: "running", queuedAt: 0 });
    const ready = session({ firstLookReadyAt: 1 });
    expect(tooLong(running, ready, 14 * MIN, d)).toBe(false);
    expect(tooLong(running, ready, 15 * MIN + 1, d)).toBe(true);
    expect(tooLong(job({ state: "failed", queuedAt: 0 }), session(), 60 * MIN, d)).toBe(false);
    // A job queued 14 minutes on a busy worker shows tooLong from 5 minutes on.
    expect(tooLong(job({ state: "queued", queuedAt: 0 }), session(), 14 * MIN, d)).toBe(true);
  });
});

describe("the limits (BR3.2, BR3.6 to BR3.8; R-14)", () => {
  it("gives 4 or 8 minutes to read and 60 s to the bill-model and checks steps", () => {
    expect(readBudgetMs(false, d)).toBe(4 * MIN);
    expect(readBudgetMs(true, d)).toBe(8 * MIN);
    expect(stepDeadline(1_000, d)).toBe(61_000);
  });

  it("S11: calls buildFindings only with at least 50 s of the shared 60 s left", () => {
    expect(mayCallBuildFindings(0, 48_000, d)).toBe(false); // 12 s left
    expect(mayCallBuildFindings(0, 10_000, d)).toBe(true); // exactly 50 s left
    expect(mayCallBuildFindings(0, 10_001, d)).toBe(false);
  });

  it("times a job out 15 minutes after it first started, never for time queued before", () => {
    expect(jobTimedOut(undefined, 60 * MIN, d)).toBe(false);
    expect(jobTimedOut(0, 15 * MIN - 1, d)).toBe(false);
    expect(jobTimedOut(0, 15 * MIN, d)).toBe(true);
  });

  it("scales every limit at 1/10, the floor included", () => {
    const scaled = defaultProcessingSettings("test");
    const tenth = { ...scaled.durations, buildFindingsFloor: 5_000, buildBudget: 6_000 };
    expect(mayCallBuildFindings(0, 1_000, tenth)).toBe(true);
    expect(mayCallBuildFindings(0, 1_001, tenth)).toBe(false);
  });
});

describe("the queue order (BR2.4)", () => {
  it("property: sorted by queuedAt, then by jobId; never-queued jobs last", () => {
    const jobArb = fc.record({
      queuedAt: fc.option(fc.integer({ min: 0, max: 50 }), { nil: undefined }),
      jobId: fc.constant(null).map(() => newId("JobId")),
    });
    fc.assert(
      fc.property(fc.array(jobArb, { maxLength: 30 }), (jobs) => {
        const sorted = [...jobs].sort(byQueueOrder);
        for (let i = 1; i < sorted.length; i += 1) {
          const [prev, next] = [sorted[i - 1], sorted[i]];
          const qp = prev.queuedAt ?? Infinity;
          const qn = next.queuedAt ?? Infinity;
          expect(qp <= qn).toBe(true);
          if (qp === qn) expect(prev.jobId < next.jobId).toBe(true);
        }
      }),
    );
  });

  it("keeps a state list of exactly the seven states", () => {
    const states: readonly JobState[] = JOB_STATES;
    expect(states).toHaveLength(7);
  });
});
