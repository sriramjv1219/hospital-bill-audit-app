// The checks step (functional-spec.md W6 step 1; BR3.5, BR3.7; CN-CP1; code-generation Step 21):
// `runChecks` on the run's snapshot within 60 s. The check run's ID and purpose are written on the
// job; the outcomes are kept in memory for the findings step only. case-processing never decides
// the purpose itself: it is bill-analysis's answer.
import "@/units/case-processing/boundary";
import {
  answerOf,
  hasValue,
  type StepContext,
  type StepOutcome,
} from "@/units/case-processing/executor/steps/types";
import { stepDeadline } from "@/units/case-processing/model/limits";

/** The checks step. */
export async function checksStep(context: StepContext): Promise<StepOutcome> {
  const { run, deps, snapshot, memory } = context;
  const sessionId = run.job.sessionId;
  const deadline = stepDeadline(run.stepStartedAt("checks"), deps.settings.durations);
  const checked = answerOf(
    await run.call(() => deps.units.analysis.runChecks({ sessionId, snapshot }), deadline),
  );
  if (!hasValue(checked)) return checked;
  memory.checkRunId = checked.value.checkRunId;
  memory.purpose = checked.value.purpose;
  memory.outcomes = checked.value.outcomes;
  return {
    kind: "done",
    patch: { checkRunId: checked.value.checkRunId, runPurpose: checked.value.purpose },
  };
}
