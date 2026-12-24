// The read step (functional-spec.md W4; BR3.2, BR3.3; NFR8.4, NFR8.5; D-CD15; CN-7, CN-CP3;
// code-generation Step 21).
//
// 1. `pagesToProcess`, kept to `onlyFileIds` when set. The files of those pages join `runFileIds`
//    (the release set) in a fenced write before any page is read, so the set survives a stop; pages
//    already in `pagesAnswered` (a resumed step) are left out. `hasPhotoPages` and the session's
//    `photoPagesSeen` are set from the pages' source. A failed `pagesToProcess` fails the step.
// 2. The pages go through the reader scheduler: for each, `pageImage`, then `readPage` with the
//    configured adapter, then `recordReadResults` with the state and reading facts, and the page
//    joins `pagesAnswered` (a page whose image is gone is recorded failed). Page images and readings
//    stay in this call's memory only and are never written by this unit.
// 3. The budget (4 minutes, 8 with photographed pages) starts when the scheduler says (R-16). When it
//    runs out, pages not yet answered are dropped: the release records them failed. A stop or a lost
//    lease ends reading at once and nothing more is recorded.
// 4. A normal end, or the budget's, releases every file of `runFileIds` (BR3.3) and the step is done
//    in the same write that sets `originalsReleased`. A failure or time-out is released by the
//    executor's end of the job; a cancel releases nothing (the session's deletion removes them).
import "@/units/case-processing/boundary";
import type { PageId } from "@/contracts/types/ids";
import type {
  PageToProcess,
  ReadPageInput,
  RecordReadResultsInput,
} from "@/contracts/types/interfaces/units";
import type { ExtractionResult } from "@/contracts/types/shapes";
import type { Result } from "@/contracts/types/errors";
import { safely } from "@/units/case-processing/executor/deadline";
import type { Halt } from "@/units/case-processing/executor/jobRun";
import {
  answerOf,
  hasValue,
  type StepContext,
  type StepOutcome,
} from "@/units/case-processing/executor/steps/types";
import { readBudgetMs } from "@/units/case-processing/model/limits";
import {
  RELEASED,
  releaseOriginals,
  type ReleaseDeps,
} from "@/units/case-processing/release/releaseCoordinator";
import type { ExecutorDeps } from "@/units/case-processing/executor/steps/types";

/** The release coordinator's dependencies from the executor's. */
export function releaseDepsOf(deps: ExecutorDeps): ReleaseDeps {
  return { ...deps, intake: deps.units.intake };
}

/** What `recordReadResults` is given for one page's reading (document-intake W9). */
export function readResultOf(
  sessionId: RecordReadResultsInput["sessionId"],
  pageId: PageId,
  read: Result<ExtractionResult>,
): RecordReadResultsInput {
  if (!read.ok || read.value.state === "failed") {
    return { sessionId, pageId, readState: "failed" };
  }
  const value = read.value;
  return {
    sessionId,
    pageId,
    readState: value.state,
    ...(value.legibility !== undefined ? { legibility: value.legibility } : {}),
    ...(value.pageOfPage ? { pageOfPage: value.pageOfPage } : {}),
    ...(value.contentFound !== undefined ? { contentFound: value.contentFound } : {}),
    ...(value.printedTitle ? { printedTitle: value.printedTitle } : {}),
  };
}

type PageState = "waiting" | "reading" | "recording" | "answered" | "dropped";

/** The pages of the run, the files to release and whether any is a photograph. */
function runPages(context: StepContext, all: readonly PageToProcess[]) {
  const only = context.run.job.onlyFileIds;
  const pages = only ? all.filter((page) => only.includes(page.fileId)) : [...all];
  const runFileIds = [...context.run.job.runFileIds];
  for (const page of pages) if (!runFileIds.includes(page.fileId)) runFileIds.push(page.fileId);
  const hasPhotoPages =
    context.run.job.hasPhotoPages || pages.some((page) => page.source === "image");
  return { pages, runFileIds, hasPhotoPages };
}

/** One reading of the run's unanswered pages: answers how it ended. */
async function readPages(
  context: StepContext,
  toRead: readonly PageToProcess[],
  budgetMs: number,
): Promise<"finished" | "job-timeout" | Halt> {
  const { run, deps, memory } = context;
  const { intake, analysis, adapter } = deps.units;
  const sessionId = run.job.sessionId;
  const states = new Map<PageId, PageState>(toRead.map((p) => [p.pageId, "waiting"]));
  const recordings = new Set<Promise<unknown>>();
  let halt: Halt | undefined;
  let haltNow!: () => void;
  const halted = new Promise<"halt">((resolve) => (haltNow = () => resolve("halt")));
  const stopWith = (reason: Halt) => {
    halt ??= reason;
    haltNow();
  };

  const readOne = async (page: PageToProcess): Promise<void> => {
    if (halt || states.get(page.pageId) !== "waiting") return;
    states.set(page.pageId, "reading");
    const image = await safely(() => intake.pageImage({ sessionId, pageId: page.pageId }));
    const read: Result<ExtractionResult> = image.ok
      ? await safely(() =>
          analysis.readPage({
            sessionId,
            fileId: page.fileId,
            pageId: page.pageId,
            pageNumber: page.pageNumber,
            pageImage: image.value,
            documentType: page.documentType,
            adapter,
          } satisfies ReadPageInput),
        )
      : image;
    if (halt || states.get(page.pageId) !== "reading") return;
    const checked = await run.checkPoint();
    if (checked) return stopWith(checked);
    if (states.get(page.pageId) !== "reading") return;
    states.set(page.pageId, "recording");
    const result = readResultOf(sessionId, page.pageId, read);
    const recording = safely(() => intake.recordReadResults(result));
    recordings.add(recording);
    const recorded = await recording;
    recordings.delete(recording);
    if (!recorded.ok && recorded.error.code === "SESSION_INVALID") {
      return stopWith({ kind: "session-invalid" });
    }
    if (!recorded.ok) memory.unrecorded.push(result);
    states.set(page.pageId, "answered");
    const failed = result.readState === "failed" || !recorded.ok;
    const written = await run.update((job) => ({
      pagesAnswered: [...job.pagesAnswered, page.pageId],
      failedPages: job.failedPages + (failed ? 1 : 0),
    }));
    if (!written) stopWith({ kind: "lost" });
  };

  // A lost lease (the keeper's stop signal) ends reading at once, like a stop (BR3.10).
  const onLost = () => stopWith({ kind: "lost" });
  if (run.lost) onLost();
  else run.lostSignal.addEventListener("abort", onLost, { once: true });

  const reading = deps.scheduler.open(toRead, readOne);
  const timers = new AbortController();
  const budgetOut = reading.budgetStart.then(async (startedAt) => {
    await deps.sleep(Math.max(0, startedAt + budgetMs - deps.clock.now()), timers.signal);
    return "budget" as const;
  });
  const jobOut = deps
    .sleep(Math.max(0, run.jobDeadline() - deps.clock.now()), timers.signal)
    .then(() => "job-timeout" as const);
  const ended = await Promise.race([
    reading.finished.then(() => "finished" as const),
    budgetOut,
    jobOut,
    halted,
  ]);
  timers.abort();
  run.lostSignal.removeEventListener("abort", onLost);
  reading.end();
  // Pages not answered are dropped (a late answer is never recorded); a result being recorded is
  // waited for, so the release does not record that page a second time.
  for (const [pageId, state] of states)
    if (state !== "answered" && state !== "recording") {
      states.set(pageId, "dropped");
    }
  await Promise.all(recordings);
  await run.settled();
  if (halt) return halt;
  if (ended === "job-timeout") return "job-timeout";
  return "finished";
}

/** The read step. */
export async function readStep(context: StepContext): Promise<StepOutcome> {
  const { run, deps, memory } = context;
  const sessionId = run.job.sessionId;
  const asked = answerOf(await run.call(() => deps.units.intake.pagesToProcess(sessionId)));
  if (!hasValue(asked)) return asked;
  const { pages, runFileIds, hasPhotoPages } = runPages(context, asked.value);
  memory.pages = pages;
  // The release set is known before any page is read, so it survives a stop (BR3.2).
  if (!(await run.write({ runFileIds, hasPhotoPages }))) return { kind: "lost" };
  if (hasPhotoPages) {
    const marked = await deps.store.markPhotoPagesSeen(run.job.jobId, run.token, sessionId);
    if (!marked.ok || !marked.value) {
      run.markLost();
      return { kind: "lost" };
    }
  }
  const answered = new Set<PageId>(run.job.pagesAnswered);
  const toRead = pages.filter((page) => !answered.has(page.pageId));
  const ended = await readPages(
    context,
    toRead,
    readBudgetMs(hasPhotoPages, deps.settings.durations),
  );
  if (ended === "job-timeout") return { kind: "job-timeout" };
  if (ended !== "finished") return ended;
  const released = await releaseOriginals(run, releaseDepsOf(deps), "read-done", {
    pages,
    unrecorded: memory.unrecorded,
  });
  if (!released) return { kind: "lost" };
  memory.unrecorded = [];
  return { kind: "done", patch: RELEASED };
}
