// The bill-model step (functional-spec.md W5; BR3.4, BR3.7; document-intake W11; code-generation
// Step 21): document-intake's current inputs, the build with the run's snapshot and the bill stage,
// then the duplicate pages and summary-bill files back to document-intake. A failure of any of the
// three fails the step; all three share the step's 60 s limit.
import "@/units/case-processing/boundary";
import {
  answerOf,
  hasValue,
  type StepContext,
  type StepOutcome,
} from "@/units/case-processing/executor/steps/types";
import { stepDeadline } from "@/units/case-processing/model/limits";

/** The bill-model step. */
export async function billModelStep(context: StepContext): Promise<StepOutcome> {
  const { run, deps, snapshot } = context;
  const { intake, analysis, billStageFor } = deps.units;
  const sessionId = run.job.sessionId;
  const deadline = stepDeadline(run.stepStartedAt("bill-model"), deps.settings.durations);
  const inputs = answerOf(await run.call(() => intake.billModelInputs(sessionId), deadline));
  if (!hasValue(inputs)) return inputs;
  const billStage = inputs.value.billStage ?? billStageFor?.(sessionId);
  const model = answerOf(
    await run.call(
      () =>
        analysis.buildBillModel({
          sessionId,
          snapshot,
          ...(billStage ? { billStage } : {}),
          documents: inputs.value.documents,
        }),
      deadline,
    ),
  );
  if (!hasValue(model)) return model;
  const recorded = answerOf(
    await run.call(
      () =>
        intake.recordBillModelResults({
          sessionId,
          duplicatePages: model.value.duplicatePages,
          summaryBillFileIds: model.value.summaryBillFileIds,
        }),
      deadline,
    ),
  );
  return hasValue(recorded) ? { kind: "done" } : recorded;
}
