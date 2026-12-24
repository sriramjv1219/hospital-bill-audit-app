// The five steps and their start points (BR3.1; functional-spec.md sections 6 and 7;
// code-generation Step 7). Pure. Steps before a run's start count as `done` from the results
// already held; the start step and later ones start `pending`.
import "@/units/case-processing/boundary";
import {
  START_STEPS,
  STEP_NAMES,
  type StartStep,
  type StepName,
  type StepStatus,
} from "@/units/case-processing/model/records";

/** A step's place in the fixed order, 0 for read. */
export function stepIndex(step: StepName): number {
  return STEP_NAMES.indexOf(step);
}

/** The earlier of two start points (read before bill-model before checks; BR2.3). */
export function earlierStart(a: StartStep, b: StartStep): StartStep {
  return START_STEPS.indexOf(a) <= START_STEPS.indexOf(b) ? a : b;
}

/**
 * The start point a run needs to redo `step` (W10 step 3; BR5.2): read for read, bill-model for
 * bill-model, checks for checks, findings and report, because check outcomes and a building
 * revision are not kept between runs.
 */
export function startPointOf(step: StepName): StartStep {
  if (step === "read") return "read";
  if (step === "bill-model") return "bill-model";
  return "checks";
}

/** The five steps of a run from `fromStep`: earlier ones done, the rest pending (BR3.1). */
export function initialSteps(fromStep: StartStep): StepStatus[] {
  const start = stepIndex(fromStep);
  return STEP_NAMES.map((step, i) => ({ step, state: i < start ? "done" : "pending" }));
}

/** The first step that is not `done`, or undefined when all five are (a completed run). */
export function firstStepNotDone(steps: readonly StepStatus[]): StepName | undefined {
  for (const name of STEP_NAMES) {
    const status = steps.find((s) => s.step === name);
    if (status?.state !== "done") return name;
  }
  return undefined;
}

/** The state of one step of a job. */
export function stateOf(steps: readonly StepStatus[], step: StepName): StepStatus["state"] {
  return steps.find((s) => s.step === step)?.state ?? "pending";
}

/**
 * The steps of a job resumed from `fromStep` (BR5.2): the start step and every later one pending
 * again, with their times cleared; earlier steps keep what they were.
 */
export function resumedSteps(steps: readonly StepStatus[], fromStep: StartStep): StepStatus[] {
  const start = stepIndex(fromStep);
  return STEP_NAMES.map((name, i) => {
    const status = steps.find((s) => s.step === name) ?? { step: name, state: "pending" as const };
    return i < start ? status : { step: name, state: "pending" };
  });
}

/** True when `steps` holds exactly the five steps in order (entities.md constraint). */
export function hasFiveSteps(steps: readonly StepStatus[]): boolean {
  return steps.length === STEP_NAMES.length && steps.every((s, i) => s.step === STEP_NAMES[i]);
}
