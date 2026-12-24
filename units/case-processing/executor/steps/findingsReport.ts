// The findings and report steps (functional-spec.md W6 steps 2 to 4; BR3.6, BR3.7; findings-report
// W1, W2 and its security-design section 10; review R-14; CN-19; code-generation Step 21).
//
// The two steps share one 60 s budget from the start of the findings step. The findings step asks
// bill-analysis for the report's bill details, and calls `buildFindings` only while at least the
// floor (50 s, scaled) of that budget is left; otherwise it fails without calling it. It passes the
// check run's ID, the purpose bill-analysis answered and the run's rule label. The report step
// builds exactly the revision `buildFindings` opened, within what is left of the same budget.
import "@/units/case-processing/boundary";
import { internal } from "@/contracts/server/errors/result";
import {
  answerOf,
  hasValue,
  type StepContext,
  type StepOutcome,
} from "@/units/case-processing/executor/steps/types";
import { buildDeadline, mayCallBuildFindings } from "@/units/case-processing/model/limits";

/** The findings step. */
export async function findingsStep(context: StepContext): Promise<StepOutcome> {
  const { run, deps, snapshot, memory } = context;
  const sessionId = run.job.sessionId;
  const durations = deps.settings.durations;
  const startedAt = run.stepStartedAt("findings");
  const deadline = buildDeadline(startedAt, durations);
  if (!memory.checkRunId || !memory.purpose || !memory.outcomes) {
    return { kind: "failed", code: "INTERNAL" };
  }
  const { checkRunId, purpose, outcomes } = memory;
  const details = answerOf(
    await run.call(() => deps.units.analysis.reportDetails(sessionId), deadline),
  );
  if (!hasValue(details)) return details;
  if (!mayCallBuildFindings(startedAt, run.now(), durations)) {
    return { kind: "failed", code: "STEP_TIMEOUT" };
  }
  const built = answerOf(
    await run.call(
      () =>
        deps.units.findings.buildFindings({
          sessionId,
          run: { checkRunId, purpose, ruleLibraryVersion: snapshot.ruleLibraryVersion },
          outcomes,
          snapshot,
          billDetails: details.value,
        }),
      deadline,
    ),
  );
  if (!hasValue(built)) return built;
  memory.revision = built.value.revision;
  return { kind: "done", patch: { findingsRevision: built.value.revision } };
}

/** The report step. */
export async function reportStep(context: StepContext): Promise<StepOutcome> {
  const { run, deps, snapshot, memory } = context;
  const sessionId = run.job.sessionId;
  const deadline = buildDeadline(run.stepStartedAt("findings"), deps.settings.durations);
  const checkRunId = memory.checkRunId;
  const revision = memory.revision;
  if (!checkRunId || revision === undefined) return { kind: "failed", code: "INTERNAL" };
  const reported = answerOf(
    await run.call(
      () =>
        revision > 0
          ? deps.units.findings.buildReport({ sessionId, checkRunId, revision, snapshot })
          : Promise.resolve(internal("no revision to report")),
      deadline,
    ),
  );
  return hasValue(reported) ? { kind: "done" } : reported;
}
