import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { fail, internal, okVoid } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { LOG_STEPS, type LogStep } from "@/contracts/server/log/events";
import { log, logFault } from "@/contracts/server/log/logger";
import { ScheduledJobInput } from "@/contracts/server/schemas/operations";

/** Interval bounds for a scheduled job (BR6.1). */
export const MIN_INTERVAL_SECONDS = 60;
/** The longest interval a scheduled job may have: one day (BR6.1). */
export const MAX_INTERVAL_SECONDS = 86_400;

/**
 * Checks a job before it is registered: a ScheduledJob shape, a unique non-empty name,
 * and a whole-number interval from 60 to 86,400 seconds (BR6.1, CN-1).
 */
export function validateScheduledJob(
  job: unknown,
  registeredNames: ReadonlySet<string>,
): Result<void> {
  const parsed = ScheduledJobInput.safeParse(job);
  if (!parsed.success) return fail("VALIDATION_FAILED", "not a scheduled job");
  const { name, intervalSeconds } = parsed.data;
  if (name.trim().length === 0 || name.length > 64) {
    return fail("VALIDATION_FAILED", "job name is empty or too long");
  }
  if (
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < MIN_INTERVAL_SECONDS ||
    intervalSeconds > MAX_INTERVAL_SECONDS
  ) {
    return fail("VALIDATION_FAILED", "job interval is outside 60 to 86,400 seconds");
  }
  if (registeredNames.has(name)) return fail("VALIDATION_FAILED", "job name already registered");
  return okVoid();
}

/** What one run attempt did. */
export type RunOutcome =
  | { readonly status: "ran"; readonly processed: number }
  | { readonly status: "skipped" }
  | { readonly status: "failed"; readonly code: ErrorCode };

interface JobEntry {
  readonly job: ScheduledJob;
  running: boolean;
  lastStartedAt?: number;
}

function stepOf(name: string): LogStep | undefined {
  return (LOG_STEPS as readonly string[]).includes(name) ? (name as LogStep) : undefined;
}

/**
 * Registers scheduled jobs and runs them one at a time per job (BR6.2): a run that is due
 * while the previous run of the same job is still going is skipped, and the next run
 * catches up because each job processes everything due (BR6.3). A failed run, and a run
 * that did not start on time, raise an alert (BR6.4). Which scheduler calls `runDue` is
 * chosen with hosting (OQ2); in the skeleton the dev and E2E job driver calls it
 * (contracts/standins/devJobDriver.ts).
 */
export class JobRunner {
  private readonly jobs = new Map<string, JobEntry>();

  register(job: unknown): Result<void> {
    const valid = validateScheduledJob(job, new Set(this.jobs.keys()));
    if (!valid.ok) return valid;
    const scheduled = job as ScheduledJob;
    this.jobs.set(scheduled.name, { job: scheduled, running: false });
    return okVoid();
  }

  /** Names of the registered jobs. */
  names(): string[] {
    return [...this.jobs.keys()];
  }

  /** Runs the named job now, unless its previous run is still going. */
  async runOnce(name: string, now: number = Date.now()): Promise<RunOutcome> {
    const entry = this.jobs.get(name);
    if (!entry) return { status: "failed", code: "NOT_FOUND" };
    const step = stepOf(name);
    if (entry.running) {
      log("scheduled-job.skipped", { step });
      return { status: "skipped" };
    }
    entry.running = true;
    entry.lastStartedAt = now;
    let result: Result<{ processed: number }>;
    try {
      result = await entry.job.run();
    } catch (error) {
      logFault("unit.fault", error, { step });
      result = internal();
    } finally {
      entry.running = false;
    }
    if (!result.ok) {
      raiseAlert("alert.scheduled-job-failed", { step, code: result.error.code });
      return { status: "failed", code: result.error.code };
    }
    log("scheduled-job.ran", { step, count: result.value.processed });
    return { status: "ran", processed: result.value.processed };
  }

  /**
   * Runs every job whose interval has passed since its last start. A job whose last start
   * is more than two intervals ago missed a run, which raises an alert (BR6.4).
   */
  async runDue(now: number = Date.now()): Promise<Record<string, RunOutcome>> {
    const outcomes: Record<string, RunOutcome> = {};
    const due = [...this.jobs.values()].filter(
      (entry) =>
        entry.lastStartedAt === undefined ||
        now - entry.lastStartedAt >= entry.job.intervalSeconds * 1000,
    );
    for (const entry of due) {
      const intervalMs = entry.job.intervalSeconds * 1000;
      if (entry.lastStartedAt !== undefined && now - entry.lastStartedAt >= 2 * intervalMs) {
        raiseAlert("alert.scheduled-job-missed", { step: stepOf(entry.job.name) });
      }
    }
    await Promise.all(
      due.map(async (entry) => {
        outcomes[entry.job.name] = await this.runOnce(entry.job.name, now);
      }),
    );
    return outcomes;
  }
}
