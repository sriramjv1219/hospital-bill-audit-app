// What a step is given and what it answers (functional-spec.md W3 to W6; code-generation Step 21).
// The check outcomes, the check run and the building revision pass from one step to the next in the
// worker's memory only and are dropped when the job ends (BR3.5; security-design section 7): a
// resumed or retried run starts from the checks step for that reason.
import "@/units/case-processing/boundary";
import type { CheckRunId } from "@/contracts/types/ids";
import type { PageToProcess, RecordReadResultsInput } from "@/contracts/types/interfaces/units";
import type { CheckOutcome, RuleSnapshot } from "@/contracts/types/shapes";
import type { Called, Halt, JobRun, JobRunDeps } from "@/units/case-processing/executor/jobRun";
import type { RunPurpose } from "@/units/case-processing/model/records";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import type { ReaderScheduler } from "@/units/case-processing/reading/readerScheduler";
import type { JobPatch } from "@/units/case-processing/store/store";

/** What the executor and its steps are built with. */
export interface ExecutorDeps extends JobRunDeps {
  readonly units: ProcessingUnits;
  readonly scheduler: ReaderScheduler;
}

/** Kept in memory between the steps of one run. */
export interface RunMemory {
  /** The pages the read step worked on, for the release of a failed or timed-out read. */
  pages?: readonly PageToProcess[];
  /** Read results document-intake refused, retried once by the release (NFR8.4). */
  unrecorded: RecordReadResultsInput[];
  checkRunId?: CheckRunId;
  purpose?: RunPurpose;
  outcomes?: CheckOutcome[];
  revision?: number;
}

/** One step's inputs. */
export interface StepContext {
  readonly run: JobRun;
  readonly deps: ExecutorDeps;
  readonly snapshot: RuleSnapshot;
  readonly memory: RunMemory;
}

/** The failure codes a step ends with. */
export type StepFailure = "STEP_FAILED" | "STEP_TIMEOUT" | "INTERNAL";

/** How a step ended; `patch` joins the write that records it (the read step's release fields). */
export type StepOutcome = (
  { readonly kind: "done" } | { readonly kind: "failed"; readonly code: StepFailure } | Halt
) & { readonly patch?: JobPatch };

/** A call's answer, or how the step ends instead: a failed call fails the step (BR3.9). */
export function answerOf<T>(called: Called<T>): { readonly value: T } | StepOutcome {
  if (called.kind === "answered") {
    return called.result.ok
      ? { value: called.result.value }
      : { kind: "failed", code: "STEP_FAILED" };
  }
  if (called.kind === "step-timeout") return { kind: "failed", code: "STEP_TIMEOUT" };
  return called;
}

/** True when `answerOf` gave a value. */
export function hasValue<T>(
  answer: { readonly value: T } | StepOutcome,
): answer is { readonly value: T } {
  return "value" in answer;
}
