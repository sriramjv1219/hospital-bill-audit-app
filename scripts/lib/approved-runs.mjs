// The approved accuracy runs the release check reads (bill-analysis cicd-pipeline section 1.1;
// findings-report cicd-pipeline section 1.1, R-04, R-17). `accuracy/approved-runs.json` is written
// by the founder through a pull request and starts empty; until it exists, no entry approves
// anything. A release that enables the `production-real` tier needs an entry whose check-logic
// digest equals the release's and whose `findingsReportExercised` is exactly `true`: a missing or
// any other value counts as false, so the check fails closed. The accuracy runner, not this
// module, writes the field (R-17). Node built-ins only.
import { readFile } from "node:fs/promises";

/** The file the founder keeps the approved runs in, relative to the repository root. */
export const APPROVED_RUNS_FILE = "accuracy/approved-runs.json";

const DIGEST = /^[0-9a-f]{64}$/;

/**
 * The approved runs from the file's text: a JSON array, or `{ "runs": [...] }`. A missing file is
 * an empty list; a file that is not one of those shapes is an error, so a broken file never passes.
 */
export async function readApprovedRuns(file, read = (f) => readFile(f, "utf8")) {
  let text;
  try {
    text = await read(file);
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(text);
  const runs = Array.isArray(parsed) ? parsed : parsed?.runs;
  if (!Array.isArray(runs)) throw new Error(`${file} is not a list of approved runs`);
  return runs;
}

/** Whether an entry counts as having exercised findings-report: only an exact `true`. */
export function findingsReportExercised(entry) {
  return entry?.findingsReportExercised === true;
}

/**
 * Whether a release with this check-logic digest may enable the `production-real` tier: some
 * approved run has the same digest and exercised findings-report's own grouping and classing.
 */
export function productionRealAllowed(entries, releaseDigest) {
  if (!DIGEST.test(String(releaseDigest ?? ""))) return false;
  return (entries ?? []).some(
    (entry) => entry?.checkLogicDigest === releaseDigest && findingsReportExercised(entry),
  );
}
