// The report and progress loaders of `JourneyProvider` (BR5.1 to BR5.6, BR6.10, BR7.11; NFR2.2,
// NFR2.3; FD R-02, R-12; security design section 11). `readProgress` is the one progress read
// (the poll and every screen use it); `loadReport` reads `GET /report` and, when it is not a full
// report, routes by the job state; `retryAfterGeneral` is the general message's "Try again".
// Only a full report is kept as "the report" (BR6.10).
import type { Progress, ReportContent } from "@/contracts/types/shapes";
import { api, type ApiCall } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isIdleStatus, isProgress, isReportContent } from "@/units/family-ui/api/guards";
import type { JourneyAction, JourneyState } from "./store";
import type { ProgressRead } from "./useProgressPoll";

/** The API call the loaders use (the real `api()` by default). */
export type LoaderCall = ApiCall;

/** What the loaders need from the provider. */
export interface LoaderDeps {
  readonly getState: () => JourneyState;
  readonly dispatch: (action: JourneyAction) => void;
  readonly call?: LoaderCall;
  readonly now?: () => number;
  /** The change notice between two full reports (Step 32); none until it is built. */
  readonly changeNotice?: (previous: ReportContent, current: ReportContent) => string | undefined;
}

const callOf = (deps: LoaderDeps): LoaderCall => deps.call ?? (api as LoaderCall);

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/**
 * One `GET /progress` into the store. The estimate starts the first time this tab sees the job
 * queued or running (BR5.2) and restarts for a new job (a retry clears it before this read).
 */
export async function readProgress(deps: LoaderDeps): Promise<ProgressRead> {
  try {
    const { value } = await callOf(deps)("GET", "/api/progress", { guard: isProgress });
    deps.dispatch({ type: "job", job: value });
    const running = value.jobState === "queued" || value.jobState === "running";
    if (running && deps.getState().estimateStart === undefined) {
      deps.dispatch({ type: "estimate-start", at: (deps.now ?? Date.now)() });
    }
    return { kind: "progress", progress: value };
  } catch (error) {
    const code = codeOf(error);
    if (code === "RATE_LIMITED") return { kind: "rate-limited" };
    if (code === "NOT_FOUND") return { kind: "not-found" };
    return { kind: "failed", code };
  }
}

/** Where the report screen stands after a load (security design section 11). */
export type ReportLoad =
  | { readonly kind: "report" }
  | { readonly kind: "waiting" }
  | { readonly kind: "long-wait"; readonly jobState: "failed" | "timed-out" }
  | { readonly kind: "details-needed" }
  | { readonly kind: "general"; readonly retry: boolean }
  | { readonly kind: "route"; readonly to: "/upload" | "/confirm" | "/consent" }
  | { readonly kind: "error"; readonly code: string };

/** Stores a full report; a greater revision moves the old one to `previous` with the notice. */
function storeReport(deps: LoaderDeps, report: ReportContent): void {
  const shown = deps.getState().report;
  if (shown !== undefined && report.revision === shown.revision) {
    deps.dispatch({ type: "report-refresh", report });
    return;
  }
  const newer = shown !== undefined && report.revision > shown.revision;
  const notice = newer && deps.changeNotice ? deps.changeNotice(shown, report) : undefined;
  deps.dispatch(
    notice === undefined ? { type: "report", report } : { type: "report", report, notice },
  );
}

/** Routes by the job state after a first-look answer or a 409 (the second table of section 11). */
async function byJobState(
  deps: LoaderDeps,
  progress: Progress,
  rereadOnReady: boolean,
): Promise<ReportLoad> {
  switch (progress.jobState) {
    case "queued":
    case "running":
      deps.dispatch({
        type: "waiting",
        value: deps.getState().report ? "updating" : "still-checking",
      });
      return { kind: "waiting" };
    case "failed":
    case "timed-out":
      return { kind: "long-wait", jobState: progress.jobState };
    case "completed":
      if (progress.reportReady && rereadOnReady) return loadReport(deps, false);
      if (progress.reportReady) return { kind: "general", retry: true };
      if (deps.getState().caseSubmitted) return { kind: "general", retry: true };
      deps.dispatch({ type: "details-needed", value: true });
      return { kind: "details-needed" };
    case "cancelled": {
      // The session is ending: no retry is ever sent. A 401 ends the tab through the API hook.
      await callOf(deps)("GET", "/api/session/status", { guard: isIdleStatus }).catch(
        () => undefined,
      );
      return { kind: "general", retry: false };
    }
  }
}

/** BR5.6: a 404 from a read routes to where the check stands, after one progress read. */
export async function whereCheckStands(deps: LoaderDeps): Promise<ReportLoad> {
  const read = await readProgress(deps);
  if (read.kind === "not-found") return { kind: "route", to: "/upload" };
  if (read.kind === "failed") {
    return read.code === "GATE_NOT_PASSED"
      ? { kind: "route", to: "/consent" }
      : { kind: "error", code: read.code };
  }
  if (read.kind === "rate-limited") return { kind: "error", code: "RATE_LIMITED" };
  const progress = read.progress;
  if (progress.jobState === "completed" && !progress.reportReady) {
    return { kind: "route", to: "/confirm" };
  }
  return byJobState(deps, progress, true);
}

/**
 * Reads `GET /report` (W16 step 1). A full answer is stored. A first-look answer or a 409 reads
 * `GET /progress` and routes by the job state; a 404 applies BR5.6. `rereadOnReady` lets a
 * completed job with `reportReady` read the report once more, and only once.
 */
export async function loadReport(deps: LoaderDeps, rereadOnReady = true): Promise<ReportLoad> {
  let report: ReportContent;
  try {
    report = (await callOf(deps)("GET", "/api/report", { guard: isReportContent })).value;
  } catch (error) {
    const code = codeOf(error);
    if (code === "NOT_FOUND") return whereCheckStands(deps);
    if (code !== "JOB_RUNNING") {
      return code === "GATE_NOT_PASSED"
        ? { kind: "route", to: "/consent" }
        : { kind: "error", code };
    }
    return afterNotFull(deps, rereadOnReady);
  }
  if (report.purpose === "full") {
    storeReport(deps, report);
    return { kind: "report" };
  }
  // A first-look answer is never kept as the report (BR6.10).
  return afterNotFull(deps, rereadOnReady);
}

async function afterNotFull(deps: LoaderDeps, rereadOnReady: boolean): Promise<ReportLoad> {
  const read = await readProgress(deps);
  if (read.kind === "not-found") return { kind: "route", to: "/upload" };
  if (read.kind !== "progress") {
    return { kind: "error", code: read.kind === "failed" ? read.code : "RATE_LIMITED" };
  }
  return byJobState(deps, read.progress, rereadOnReady);
}

/**
 * The general message's "Try again" (completed without `reportReady` after the case was
 * submitted): one progress read, then the report on `reportReady`. Nothing is sent.
 */
export async function retryAfterGeneral(deps: LoaderDeps): Promise<ReportLoad> {
  const read = await readProgress(deps);
  if (read.kind === "progress" && read.progress.reportReady) return loadReport(deps, false);
  if (read.kind === "progress") return byJobState(deps, read.progress, false);
  if (read.kind === "not-found") return { kind: "route", to: "/upload" };
  return { kind: "error", code: read.kind === "failed" ? read.code : "RATE_LIMITED" };
}
