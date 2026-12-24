// The job-executor harness (code-generation Step 24): the in-memory store on the real clock, which
// Jest's modern fake timers control, stub units that answer from synthetic data and can fail, be
// slow or pause, and a call log in order. No bill content exists here: pages are IDs and numbers,
// readings are made-up counts, and the snapshot is the deep-frozen stub `stand-in-0`.
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { CheckRunId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { PageToProcess, PinnedSnapshot } from "@/contracts/types/interfaces/units";
import type { ExtractionResult, RuleSnapshot } from "@/contracts/types/shapes";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { realSleep, systemClock } from "@/units/case-processing/boundary";
import { JobExecutor } from "@/units/case-processing/executor/jobExecutor";
import type { ProcessingJobRecord, RunPurpose } from "@/units/case-processing/model/records";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import { startJob } from "@/units/case-processing/operations/startJob";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import { ReaderScheduler } from "@/units/case-processing/reading/readerScheduler";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { newFile, newSession, pagesOf } from "../support";

/** The stub calls a test can script. */
export type CallName =
  | "pagesToProcess"
  | "pageImage"
  | "readPage"
  | "recordReadResults"
  | "releaseOriginal"
  | "billModelInputs"
  | "buildBillModel"
  | "recordBillModelResults"
  | "runChecks"
  | "reportDetails"
  | "buildFindings"
  | "buildReport"
  | "pinSnapshot"
  | "snapshotAt";

/** How the stubs behave; every field is optional. */
export interface Script {
  /** Fails the call (once per entry in the list, in order; `true` keeps failing). */
  fail?: Partial<Record<CallName, ErrorCode | ErrorCode[]>>;
  /** Delays the call by this many (fake) milliseconds. */
  delayMs?: Partial<Record<CallName, number>>;
  /** Per-page read time in (fake) milliseconds. */
  readMs?: (page: number) => number;
  /** Per-page read outcome; `read` by default. */
  readState?: (page: number) => "read" | "unreadable" | "failed" | "error";
  /** What `runChecks` answers as the run's purpose. */
  purpose?: RunPurpose;
  /** What `pinSnapshot` answers. */
  pinned?: () => Result<PinnedSnapshot>;
  /** Awaited at the start of the named call (pausing a call until the test lets it go). */
  gate?: Partial<Record<CallName, () => Promise<void>>>;
}

function wait(ms: number | undefined): Promise<void> {
  return ms ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** A synthetic reading of one page. */
function readingOf(pageId: PageId, page: number, state: "read" | "unreadable" | "failed") {
  return ok({
    extractionId: newId("ExtractionId"),
    pageId,
    state,
    lineCount: state === "read" ? 3 : 0,
    legibility: 0.9,
    pageOfPage: { current: page, total: 99 },
    contentFound: true,
  } as ExtractionResult);
}

/** A harness over one session with the given pages. */
export function executorHarness(options: { pages?: PageToProcess[]; script?: Script } = {}) {
  registerCaseProcessingLogValues();
  const sessionId: SessionId = newSession();
  const fileId: FileId = newFile();
  const pages: PageToProcess[] = options.pages ?? pagesOf(fileId, 3);
  const script: Script = options.script ?? {};
  const calls: string[] = [];
  const recorded: { pageId: PageId; readState: string }[] = [];
  const released: FileId[] = [];
  const pagesByPageId = new Map(pages.map((p) => [p.pageId, p]));
  let inFlightReads = 0;
  let maxInFlightReads = 0;
  const failures = new Map<CallName, ErrorCode[] | ErrorCode>(
    Object.entries(script.fail ?? {}) as [CallName, ErrorCode | ErrorCode[]][],
  );

  async function stub<T>(name: CallName, answer: () => Result<T>): Promise<Result<T>> {
    calls.push(name);
    await script.gate?.[name]?.();
    await wait(script.delayMs?.[name]);
    const failing = failures.get(name);
    if (failing) {
      if (Array.isArray(failing)) {
        const code = failing.shift();
        if (code) return fail(code, "synthetic failure");
      } else {
        return fail(failing, "synthetic failure");
      }
    }
    return answer();
  }

  const units: ProcessingUnits = {
    intake: {
      pagesToProcess: (sid) =>
        stub("pagesToProcess", () => ok(sid === sessionId ? [...pages] : [])),
      pageImage: () => stub("pageImage", () => ok(new Uint8Array([1, 2, 3]))),
      recordReadResults: (input) =>
        stub("recordReadResults", () => {
          recorded.push({ pageId: input.pageId, readState: input.readState });
          return okVoid();
        }),
      releaseOriginal: (input) =>
        stub("releaseOriginal", () => {
          released.push(input.fileId);
          return ok({ deleted: true as const });
        }),
      billModelInputs: () => stub("billModelInputs", () => ok({ documents: [] })),
      recordBillModelResults: () => stub("recordBillModelResults", () => okVoid()),
    },
    analysis: {
      readPage: async (input) => {
        inFlightReads += 1;
        maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
        try {
          await wait(script.readMs?.(input.pageNumber));
          const state = script.readState?.(input.pageNumber) ?? "read";
          return await stub("readPage", () =>
            state === "error"
              ? fail("READ_FAILED", "synthetic")
              : readingOf(input.pageId, input.pageNumber, state),
          );
        } finally {
          inFlightReads -= 1;
        }
      },
      buildBillModel: () =>
        stub("buildBillModel", () =>
          ok({
            caseId: newId("CaseId"),
            consistencyIssues: [],
            duplicatePages: [],
            summaryBillFileIds: [],
          }),
        ),
      runChecks: () =>
        stub("runChecks", () =>
          ok({
            checkRunId: newId("CheckRunId") as CheckRunId,
            purpose: script.purpose ?? "full",
            outcomes: [],
          }),
        ),
      reportDetails: () => stub("reportDetails", () => ok({} as never)),
    },
    findings: {
      buildFindings: () => stub("buildFindings", () => ok({ findingIds: [], revision: 1 })),
      buildReport: () =>
        stub("buildReport", () => ok({ reportId: newId("ReportId"), revision: 1 })),
    },
    rules: {
      pinSnapshot: () =>
        stub("pinSnapshot", () =>
          script.pinned
            ? script.pinned()
            : ok({ snapshot: STUB_RULE_SNAPSHOT, usedFallback: false }),
        ),
      snapshotAt: (input) =>
        stub("snapshotAt", (): Result<RuleSnapshot> =>
          ok({ ...STUB_RULE_SNAPSHOT, ruleLibraryVersion: input.ruleLibraryVersion }),
        ),
    },
    adapter: {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => fail("INTERNAL", "never called directly"),
    },
  };

  const store = new InMemoryProcessingStore({ clock: systemClock });
  const settings = defaultProcessingSettings("test");
  const scheduler = new ReaderScheduler({ clock: systemClock });
  let queued = 0;
  const executor = new JobExecutor({
    store,
    clock: systemClock,
    sleep: realSleep,
    settings,
    units,
    scheduler,
    onQueued: () => void (queued += 1),
  });
  const operations: OperationsContext = {
    store,
    clock: systemClock,
    settings,
    intake: units.intake,
  };

  return {
    sessionId,
    fileId,
    pages,
    pagesByPageId,
    units,
    store,
    settings,
    scheduler,
    executor,
    operations,
    calls,
    recorded,
    released,
    get maxInFlightReads() {
      return maxInFlightReads;
    },
    get heldQueued() {
      return queued;
    },
    failures,
    /** Starts a job through the operations, as a route would. */
    async start(from: "read" | "bill-model" | "checks" = "read", onlyFileId?: FileId) {
      const started = await startJob(operations, {
        sessionId,
        from,
        ...(onlyFileId ? { onlyFileId } : {}),
      });
      if (!started.ok) throw new Error(`startJob failed: ${started.error.code}`);
      return started.value.jobId;
    },
    /** Claims the next job (the in-app worker's claim, without a lease keeper). */
    async claim(): Promise<ProcessingJobRecord> {
      const claimed = await store.claimNext("w-test", settings.durations.lease);
      if (!claimed.ok || !claimed.value) throw new Error("nothing to claim");
      return claimed.value;
    },
    /** Claims and runs the next job, letting fake time pass until it ends. */
    async runNext(stepMs = 1_000, limitMs = 30 * 60_000): Promise<ProcessingJobRecord> {
      const job = await this.claim();
      let done = false;
      const running = executor.run(job).then(() => void (done = true));
      for (let waited = 0; !done && waited <= limitMs; waited += stepMs) {
        await jest.advanceTimersByTimeAsync(stepMs);
      }
      await running;
      return this.job(job.jobId);
    },
    /** The job as stored. */
    async job(jobId: string): Promise<ProcessingJobRecord> {
      const view = await store.readSession(sessionId);
      const found = view.ok ? view.value.jobs.find((j) => j.jobId === jobId) : undefined;
      if (!found) throw new Error("no such job");
      return found;
    },
    async session() {
      const view = await store.readSession(sessionId);
      if (!view.ok) throw new Error("store failed");
      return view.value;
    },
  };
}

export type ExecutorHarness = ReturnType<typeof executorHarness>;
