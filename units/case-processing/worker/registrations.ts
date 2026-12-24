// The worker's scheduled-job registrations (functional-spec.md W11 step 1; BR7.1, BR7.2, BR8.2;
// infrastructure-specification "Shared Infrastructure"; code-generation Step 38). At start-up the
// worker is given every unit's `ScheduledJob`s, each built by its owner with that unit's own
// credentials (session-privacy's idle sweep, feedback-insights' consented-record deletion,
// document-intake's clean-up job, the rules-access and test-set jobs), and registers each one on its
// runner, which refuses an interval outside 60 to 86,400 s or a repeated name. A failed registration
// stops the start: `alert.case-processing.registration-failed` and a non-zero exit, and the
// heartbeat row's `registeredAt` is written only once every registration succeeded.
//
// The worker is handed its other units and jobs as a `WorkerComposition`; case-processing never
// imports another unit (TS-3). The stand-in profiles take theirs from the contracts container
// (`contracts/standins/container.ts`); the `launch` composition is built with hosting (OQ2).
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { LOG_STEPS, type LogStep } from "@/contracts/server/log/events";
import type { ProcessingUnits } from "@/units/case-processing/ports";

/** What the worker process is given: the units its jobs call, and every unit's scheduled jobs. */
export interface WorkerComposition {
  readonly units: ProcessingUnits;
  /** Builds the scheduled jobs, each with its owner's own credentials. */
  scheduledJobs(): Promise<Result<readonly ScheduledJob[]>>;
  /** Closes what the composition opened (the other units' pools), at exit. */
  close?(): Promise<void>;
}

/** Something that can make sure each registered job has its run-lock row. */
export interface RunLockRows {
  ensureRows(names: readonly string[]): Promise<Result<void>>;
}

function stepOf(name: string): LogStep | undefined {
  return (LOG_STEPS as readonly string[]).includes(name) ? (name as LogStep) : undefined;
}

function refuse(name: string | undefined, reason: string): Result<never> {
  raiseAlert("alert.case-processing.registration-failed", name ? { step: stepOf(name) } : {});
  return fail("VALIDATION_FAILED", reason);
}

/**
 * Registers every job on the runner, then makes sure each has its run-lock row. Any failure raises
 * the registration alert and answers the failure: the worker must not start.
 */
export async function registerScheduledJobs(
  runner: JobRunner,
  composition: Pick<WorkerComposition, "scheduledJobs">,
  rows?: RunLockRows,
): Promise<Result<readonly string[]>> {
  let jobs: Result<readonly ScheduledJob[]>;
  try {
    jobs = await composition.scheduledJobs();
  } catch {
    return refuse(undefined, "the scheduled jobs could not be built");
  }
  if (!jobs.ok) return refuse(undefined, "the scheduled jobs could not be built");
  for (const job of jobs.value) {
    const registered = runner.register(job);
    const name = typeof job?.name === "string" ? job.name : undefined;
    if (!registered.ok) return refuse(name, "a scheduled job could not be registered (BR7.1)");
  }
  const names = runner.names();
  if (rows) {
    const ensured = await rows.ensureRows(names);
    if (!ensured.ok) return refuse(undefined, "the run-lock rows could not be written");
  }
  return { ok: true, value: names };
}

/** True when the composition's units are all present (a start-up wiring check). */
export function compositionComplete(composition: WorkerComposition): Result<void> {
  const { units } = composition;
  const present = [units.intake, units.analysis, units.findings, units.rules, units.adapter].every(
    (part) => part !== undefined && part !== null,
  );
  return present ? okVoid() : fail("VALIDATION_FAILED", "the worker composition is incomplete");
}
