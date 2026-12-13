import "server-only";
import { registerLogValueValidator } from "@/contracts/server/log/logger";
import { REASON_CODES } from "@/units/accuracy-runner/shared/reasons";

/*
 * The accuracy runner's label checks for the allow-list logger (change note CN-17; NFR8.1). Every
 * line the launcher or the runner writes goes through `log`, and a label is kept only when its value
 * is one of these fixed forms, so no bill content can reach the screen or a log.
 */

/** Why a reader process was replaced; the pool's reason codes. */
export const POOL_REASONS = ["crash", "timeout", "malformed", "recycle", "start-failed"] as const;

/** The figure names the summary prints (CN-17). */
export const FIGURE_NAMES = [
  "lineAccuracyPdf",
  "lineAccuracyPhoto",
  "feature.lakh-crore-grouping",
  "feature.table-across-pages",
  "feature.handwritten-note",
  "feature.drug-line",
] as const;

const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CHECK_ID = /^chk_[a-z][a-z0-9-]{0,59}$/;

/** Registers the runner's label checks: reason codes, figure names, run IDs and check IDs. */
export function registerAccuracyLabels(): void {
  const reasons = new Set<string>([...REASON_CODES, ...POOL_REASONS]);
  registerLogValueValidator("accuracy-runner", "reasonCode", (value) => reasons.has(value));
  const figures = new Set<string>(FIGURE_NAMES);
  registerLogValueValidator("accuracy-runner", "figure", (value) => figures.has(value));
  registerLogValueValidator("accuracy-runner", "runId", (value) => RUN_ID.test(value));
  registerLogValueValidator("accuracy-runner", "checkId", (value) => CHECK_ID.test(value));
}
