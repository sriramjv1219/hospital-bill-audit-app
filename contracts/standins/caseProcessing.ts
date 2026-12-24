import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { FileId, JobId, SessionId } from "@/contracts/types/ids";
import type { BillReaderAdapter, ScheduledJob } from "@/contracts/types/interfaces/c6";
import type {
  BillAnalysis,
  CaseProcessing,
  DocumentIntake,
  FindingsReport,
  PageToProcess,
  PinnedSnapshot,
  RecordReadResultsInput,
  StartJobInput,
} from "@/contracts/types/interfaces/units";
import type { BillStage, CheckOutcome, Progress, RuleSnapshot } from "@/contracts/types/shapes";
import { fail, notImplemented, ok, okVoid } from "@/contracts/server/errors/result";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import { log, logFault } from "@/contracts/server/log/logger";
import {
  ScheduledJobInput,
  StartJobInput as StartJobSchema,
} from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import { operation } from "@/contracts/standins/operation";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";

/** The five steps of a job, in order (C1 Progress). */
export const JOB_STEPS = ["read", "bill-model", "checks", "findings", "report"] as const;
type JobStep = (typeof JOB_STEPS)[number];
type StepState = Progress["steps"][number]["state"];
type JobState = Progress["jobState"];

/** Pages of one job are read up to 6 at a time (D-CD15). */
const PARALLEL_PAGES = 6;

interface JobRecord {
  readonly jobId: JobId;
  state: JobState;
  readonly steps: Record<JobStep, StepState>;
  failedPages: number;
  /** True when the run's snapshot came from the one-hour fallback (change note CN-13; NFR5.1). */
  rulesFallback: boolean;
  /** The label of the snapshot the run pinned. */
  ruleLibraryVersion: string | undefined;
  firstLookReady: boolean;
  reportReady: boolean;
  cancelRequested: boolean;
}

/** What the case-processing stand-in is built with. */
export interface CaseProcessingDeps {
  readonly intake: DocumentIntake;
  readonly analysis: BillAnalysis;
  readonly findings: FindingsReport;
  readonly adapter: BillReaderAdapter;
  /** The pinned snapshot; the deep-frozen stub `stand-in-0` unless a test passes another. */
  readonly snapshot?: RuleSnapshot;
  /**
   * The real rules-access unit (U9). When given, each job pins its snapshot from it once at the
   * start (BR5.7) and records `rulesFallback` and the label; an empty library fails the job (BR5.5).
   * It takes the place of `snapshot`.
   */
  readonly rulesAccess?: { pinSnapshot(): Promise<Result<PinnedSnapshot>> };
  /**
   * The family's answer to "When are you checking?" for a session, passed to `buildBillModel`
   * (bill-analysis functional-spec.md section 16). The skeleton never asks it, so it is absent.
   */
  readonly billStageFor?: (sessionId: SessionId) => BillStage | undefined;
}

const ACTIVE_STATES: ReadonlySet<JobState> = new Set(["queued", "running"]);

/** Runs `task` over `items`, at most `limit` at a time. */
async function inBatches<T>(items: readonly T[], limit: number, task: (item: T) => Promise<void>) {
  for (let start = 0; start < items.length; start += limit) {
    await Promise.all(items.slice(start, start + limit).map(task));
  }
}

/**
 * The case-processing stand-in (C9; functional-spec.md section 7). `startJob` from `read`
 * runs read, bill model, checks, findings and report in order in this process, one job per
 * session. After the read step it releases every file's original, whatever the outcome
 * (FR2.3, BR10.2); a page that cannot be read is counted as failed and the job carries on
 * (BR9.2). Every job pins the same deep-frozen snapshot (BR8.2). `startJob` from `bill-model`
 * skips the read step and rebuilds from the readings already held (document-intake BR11.2,
 * CN-DI1). Before each build it asks document-intake's `billModelInputs` and passes the bill stage
 * and the documents to `buildBillModel`; after it, it passes the duplicate pairs and the
 * summary-bill files back through `recordBillModelResults` (document-intake W11).
 */
export class CaseProcessingStandIn implements CaseProcessing {
  /** The worker's job registry; nothing is scheduled in the skeleton (D-CD9). */
  readonly runner = new JobRunner();
  private readonly jobs = new KeyedStore<JobRecord>();
  private readonly current = new Map<string, JobId>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly guard = new LateWriteGuard();
  private readonly snapshot: RuleSnapshot;

  constructor(private readonly deps: CaseProcessingDeps) {
    this.snapshot = deps.snapshot ?? STUB_RULE_SNAPSHOT;
  }

  startJob(input: StartJobInput): Promise<Result<{ jobId: JobId }>> {
    return operation(StartJobSchema, input, async (i) => {
      if (i.from === "checks") return notImplemented();
      return this.guard.run(i.sessionId, async () => {
        const existing = this.currentJob(i.sessionId);
        if (existing && ACTIVE_STATES.has(existing.state)) {
          return fail("JOB_RUNNING", "a job is already running for this session");
        }
        const job: JobRecord = {
          jobId: newId("JobId"),
          state: "running",
          steps: {
            read: "pending",
            "bill-model": "pending",
            checks: "pending",
            findings: "pending",
            report: "pending",
          },
          failedPages: 0,
          rulesFallback: false,
          ruleLibraryVersion: undefined,
          firstLookReady: false,
          reportReady: false,
          cancelRequested: false,
        };
        this.jobs.put(i.sessionId, job.jobId, job);
        this.current.set(i.sessionId, job.jobId);
        log("job.started", { jobId: job.jobId });
        const run = this.runJob(i.sessionId, job, i.from === "bill-model").catch(
          (error: unknown) => {
            logFault("unit.fault", error, { jobId: job.jobId });
            job.state = "failed";
          },
        );
        this.running.set(i.sessionId, run);
        return ok({ jobId: job.jobId });
      });
    });
  }

  async retryJob(sessionId: SessionId): Promise<Result<{ jobId: JobId }>> {
    void sessionId;
    return notImplemented();
  }

  progress(sessionId: SessionId): Promise<Result<Progress>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const job = this.currentJob(sid);
      if (!job) return fail("NOT_FOUND", "no job for this session");
      return ok({
        jobState: job.state,
        steps: JOB_STEPS.map((step) => ({ step, state: job.steps[step] })),
        reportReady: job.reportReady,
        tooLong: false,
        firstLookReady: job.firstLookReady,
        failedPages: job.failedPages,
      });
    });
  }

  isPreparing(sessionId: SessionId): Promise<Result<boolean>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const job = this.currentJob(sid);
      return ok(job !== undefined && ACTIVE_STATES.has(job.state));
    });
  }

  cancel(sessionId: SessionId): Promise<Result<void>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      await this.stopJob(sid);
      return okVoid();
    });
  }

  registerScheduledJob(job: ScheduledJob): Promise<Result<void>> {
    return operation(ScheduledJobInput, job, async (j) => this.runner.register(j));
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      await this.guard.close(sid);
      await this.stopJob(sid); // normally already cancelled by endSession (BR5.7)
      this.jobs.deleteSession(sid);
      this.current.delete(sid);
      this.running.delete(sid);
      if (this.jobs.countFor(sid) > 0)
        return fail("STORE_UNAVAILABLE", "session data remains after deletion");
      return ok({ deleted: true as const });
    });
  }

  listSessionKeyedEntities(): readonly string[] {
    // The registry's case-processing entries (NFR Design change note): the stand-in keeps only
    // jobs, so the other two have nothing to delete here until the unit replaces it.
    return ["ProcessingJob", "SessionProcessing", "ProcessingRateCount"];
  }

  /** What rules the session's job ran with: the label and whether the fallback supplied them (tests; NFR5.1). */
  jobRules(
    sessionId: SessionId,
  ): { ruleLibraryVersion?: string; rulesFallback: boolean } | undefined {
    const job = this.currentJob(sessionId);
    if (!job) return undefined;
    return {
      ...(job.ruleLibraryVersion ? { ruleLibraryVersion: job.ruleLibraryVersion } : {}),
      rulesFallback: job.rulesFallback,
    };
  }

  /** Resolves when the session's running job has finished (tests). */
  async jobSettled(sessionId: SessionId): Promise<void> {
    await this.running.get(sessionId);
  }

  private currentJob(sessionId: SessionId): JobRecord | undefined {
    const jobId = this.current.get(sessionId);
    return jobId ? this.jobs.find(sessionId, jobId) : undefined;
  }

  /** Asks the running job to stop after its current call, and waits for it (BR5.7). */
  private async stopJob(sessionId: SessionId): Promise<void> {
    const job = this.currentJob(sessionId);
    if (!job || !ACTIVE_STATES.has(job.state)) return;
    job.cancelRequested = true;
    await this.running.get(sessionId);
    if (ACTIVE_STATES.has(job.state)) job.state = "cancelled";
    log("job.cancelled", { jobId: job.jobId });
  }

  /** True when the job must stop: it then writes nothing more. */
  private stopped(job: JobRecord): boolean {
    if (!job.cancelRequested) return false;
    job.state = "cancelled";
    return true;
  }

  private async runJob(sessionId: SessionId, job: JobRecord, rebuild = false): Promise<void> {
    let snapshot = this.snapshot;
    if (this.deps.rulesAccess) {
      // One pin per run: the run keeps this label whatever is approved meanwhile (BR5.7).
      const pinned = await this.deps.rulesAccess.pinSnapshot();
      if (!pinned.ok) {
        job.steps.read = "running";
        this.endStep(job, "read", false);
        return;
      }
      snapshot = pinned.value.snapshot;
      job.rulesFallback = pinned.value.usedFallback;
      job.ruleLibraryVersion = snapshot.ruleLibraryVersion;
    }
    job.steps.read = "running";
    // A rebuild reads nothing again: the readings held are used (document-intake BR11.2).
    const readOk = rebuild ? true : await this.readStep(sessionId, job);
    if (!this.endStep(job, "read", readOk) || this.stopped(job)) return;

    job.steps["bill-model"] = "running";
    const built = await this.billModelStep(sessionId, snapshot);
    if (!this.endStep(job, "bill-model", built) || this.stopped(job)) return;

    job.steps.checks = "running";
    const checks = await this.deps.analysis.runChecks({ sessionId, snapshot });
    if (!this.endStep(job, "checks", checks.ok) || this.stopped(job)) return;
    if (!checks.ok) return;
    const outcomes: CheckOutcome[] = checks.value.outcomes;
    const checkRunId = checks.value.checkRunId;

    // The findings step (findings-report W1; CN-19, R-10): the bill details, then one full run.
    // The 50 s rule and the step alert stay needs on the real case-processing (U5).
    job.steps.findings = "running";
    const billDetails = await this.deps.analysis.reportDetails(sessionId);
    const findings = billDetails.ok
      ? await this.deps.findings.buildFindings({
          sessionId,
          run: { checkRunId, purpose: "full", ruleLibraryVersion: snapshot.ruleLibraryVersion },
          outcomes,
          snapshot,
          billDetails: billDetails.value,
        })
      : billDetails;
    if (!this.endStep(job, "findings", findings.ok) || this.stopped(job)) return;
    if (!findings.ok) return;
    job.firstLookReady = true;

    // The report step completes exactly the revision buildFindings opened (R-10).
    job.steps.report = "running";
    const report = await this.deps.findings.buildReport({
      sessionId,
      checkRunId,
      revision: findings.value.revision,
      snapshot,
    });
    if (!this.endStep(job, "report", report.ok)) return;
    job.reportReady = true;
    job.state = "completed";
    log("job.completed", { jobId: job.jobId });
  }

  /**
   * The bill-model step (document-intake W11): document-intake's current inputs, the build, then
   * its results back to document-intake. A failure of either document-intake call fails the step,
   * so a build never runs on stale types and a prompt never shows stale results.
   */
  private async billModelStep(sessionId: SessionId, snapshot: RuleSnapshot): Promise<boolean> {
    const inputs = await this.deps.intake.billModelInputs(sessionId);
    if (!inputs.ok) {
      log("unit.failure", { step: "bill-model", code: inputs.error.code });
      return false;
    }
    const billStage = inputs.value.billStage ?? this.deps.billStageFor?.(sessionId);
    const model = await this.deps.analysis.buildBillModel({
      sessionId,
      snapshot,
      ...(billStage ? { billStage } : {}),
      documents: inputs.value.documents,
    });
    if (!model.ok) return false;
    const recorded = await this.deps.intake.recordBillModelResults({
      sessionId,
      duplicatePages: model.value.duplicatePages,
      summaryBillFileIds: model.value.summaryBillFileIds,
    });
    if (!recorded.ok) {
      log("unit.failure", { step: "bill-model", code: recorded.error.code });
      return false;
    }
    return true;
  }

  /** Records a step's end; a failed step fails the job (retry is offered in a later unit). */
  private endStep(job: JobRecord, step: JobStep, succeeded: boolean): boolean {
    job.steps[step] = succeeded ? "done" : "failed";
    log(succeeded ? "job.step-done" : "job.step-failed", { step, jobId: job.jobId });
    if (!succeeded && !job.cancelRequested) job.state = "failed";
    return succeeded;
  }

  /**
   * Reads every page, then releases every file's original whatever the read outcome
   * (FR2.3). A failed page is counted and the step still succeeds (BR9.2).
   */
  private async readStep(sessionId: SessionId, job: JobRecord): Promise<boolean> {
    const pages = await this.deps.intake.pagesToProcess(sessionId);
    if (!pages.ok) return false;
    await inBatches(pages.value, PARALLEL_PAGES, async (page: PageToProcess) => {
      if (!(await this.readOnePage(sessionId, page))) job.failedPages += 1;
    });
    const fileIds = [...new Set(pages.value.map((page) => page.fileId))];
    await Promise.all(fileIds.map((fileId: FileId) => this.release(sessionId, fileId)));
    return true;
  }

  /**
   * Reads one page, then records its result with document-intake once the read step has answered,
   * read, unreadable or failed (document-intake W9, CN-DI2). The printed title of page 1 goes to
   * document-intake once and is not kept here (BR1.2, BR6.3). A page whose image is no longer held
   * is not read and has no result to record.
   */
  private async readOnePage(sessionId: SessionId, page: PageToProcess): Promise<boolean> {
    const image = await this.deps.intake.pageImage({ sessionId, pageId: page.pageId });
    if (!image.ok) return false;
    const read = await this.deps.analysis.readPage({
      sessionId,
      fileId: page.fileId,
      pageId: page.pageId,
      pageNumber: page.pageNumber,
      pageImage: image.value,
      documentType: page.documentType,
      adapter: this.deps.adapter,
    });
    const result: RecordReadResultsInput = read.ok
      ? {
          sessionId,
          pageId: page.pageId,
          readState: read.value.state,
          ...(read.value.state === "failed"
            ? {}
            : {
                ...(read.value.legibility !== undefined
                  ? { legibility: read.value.legibility }
                  : {}),
                ...(read.value.pageOfPage ? { pageOfPage: read.value.pageOfPage } : {}),
                ...(read.value.contentFound !== undefined
                  ? { contentFound: read.value.contentFound }
                  : {}),
                ...(read.value.printedTitle ? { printedTitle: read.value.printedTitle } : {}),
              }),
        }
      : { sessionId, pageId: page.pageId, readState: "failed" };
    const recorded = await this.deps.intake.recordReadResults(result);
    if (!recorded.ok) log("unit.failure", { step: "read", code: recorded.error.code });
    return read.ok;
  }

  private async release(sessionId: SessionId, fileId: FileId): Promise<void> {
    const released = await this.deps.intake.releaseOriginal({ sessionId, fileId });
    // A failed release leaves the original to be deleted with the session (BR10.2).
    if (!released.ok) log("unit.failure", { step: "release-original", code: released.error.code });
  }
}
