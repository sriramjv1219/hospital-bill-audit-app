// How a tab learns that a full report exists (BR7.11; functional-spec section 2.1 point 4): when a
// screen from `/upload` on mounts and the store holds no report, one `GET /progress`, and on
// `reportReady` one `GET /report` into the store. So after a reload, adding mode, the Discard
// dialog, the exit reminders and the leave prompt all know a full report exists. The progress
// answer is returned, so the upload screen needs no second progress read for its mode.
import type { Progress } from "@/contracts/types/shapes";
import { isReportContent } from "@/units/family-ui/api/guards";
import { api } from "@/units/family-ui/api/api";
import { readProgress, type LoaderCall, type LoaderDeps } from "./loadReport";

/** What `ensureReport` found: the progress answer (if any) and whether a full report is held. */
export interface EnsuredReport {
  readonly progress?: Progress;
  readonly hasReport: boolean;
  /** The progress read's failure code, when it failed for a reason other than "no job yet". */
  readonly failed?: string;
}

/** Reads progress once and, on `reportReady`, the report, unless the store already holds one. */
export async function ensureReport(deps: LoaderDeps): Promise<EnsuredReport> {
  const held = deps.getState().report;
  const read = await readProgress(deps);
  const progress = read.kind === "progress" ? read.progress : undefined;
  const failed = read.kind === "failed" ? read.code : undefined;
  if (held) return { ...(progress ? { progress } : {}), hasReport: true };
  if (!progress?.reportReady) {
    return { ...(progress ? { progress } : {}), hasReport: false, ...(failed ? { failed } : {}) };
  }
  try {
    const call = deps.call ?? (api as LoaderCall);
    const { value } = await call("GET", "/api/report", { guard: isReportContent });
    if (value.purpose === "full") {
      deps.dispatch({ type: "report", report: value });
      return { progress, hasReport: true };
    }
  } catch {
    // The screen still works without the report; the next screen tries again.
  }
  return { progress, hasReport: false };
}
