// The three milestones of M4 (BR5.4; W12 step 2): "Reading pages" is the read step, "Running
// checks" is bill-model and checks, "Report ready" is findings and report. Each is done, current
// or waiting, always said in text.
import type { Progress } from "@/contracts/types/shapes";
import type { TextKey } from "@/text/catalogue";

/** The milestones in order, with the steps of each. */
export const MILESTONES = [
  { name: "read", label: "family.progress.milestone.read", steps: ["read"] },
  { name: "checks", label: "family.progress.milestone.checks", steps: ["bill-model", "checks"] },
  { name: "report", label: "family.progress.milestone.report", steps: ["findings", "report"] },
] as const satisfies readonly { name: string; label: TextKey; steps: readonly string[] }[];

/** One milestone's state. */
export type MilestoneState = "done" | "current" | "waiting";

/** The state of each milestone for a progress answer. */
export function milestoneStates(progress: Progress): MilestoneState[] {
  const stateOf = (step: string) => progress.steps.find((s) => s.step === step)?.state ?? "pending";
  return MILESTONES.map((m) => {
    const states = m.steps.map(stateOf);
    if (states.every((s) => s === "done")) return "done";
    if (states.some((s) => s !== "pending")) return "current";
    return "waiting";
  });
}

/** The catalogue key of a milestone state. */
export function milestoneStateKey(state: MilestoneState): TextKey {
  return `family.progress.state.${state}`;
}
