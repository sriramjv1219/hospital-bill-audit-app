import "@/units/feedback-insights/boundary";
import type { Failure, Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { internal, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import {
  isClockOutOfBounds,
  MAX_DELETION_BATCH,
  type RecordDeletion,
} from "@/units/feedback-insights/store/recordStore";

/*
 * DeletionJob (functional spec W7 section 7; BR6.3 to BR6.6; CN-24; Infra R-01; plan Step 18).
 * Each run deletes due records in batches of 500 until a batch comes back short, deletes run rows
 * older than 30 days, records the run and answers `{ processed }`. A store fault keeps what was
 * already deleted, records a failed run if the store allows it, logs `unit.failure` with step
 * `consented-record-deletion` and `deletion-failed` (or `clock-out-of-bounds`), and answers the
 * failure so the job runner raises `alert.scheduled-job-failed`. After every run the job logs
 * `record-store.gauges`: counts, sizes, the cleanup age and the store's clock offset only.
 */

/** The job's name (CN-24). */
export const DELETION_JOB_NAME = "consented-record-deletion";
/** Every minute (CN-24, D-CD9). */
export const DELETION_JOB_INTERVAL_SECONDS = 60;
/** The schedule label (CN-24). */
export const DELETION_JOB_SCHEDULE = "every minute";
/**
 * The most batches one run deletes (100,000 records). A run that reaches it stops, and the next
 * run, a minute later, goes on; the past-due gauges show the backlog.
 */
export const MAX_BATCHES_PER_RUN = 200;
/** The two past-due gauges: more than 5 minutes and more than 1 hour (observability design). */
export const PAST_DUE_5M_SECONDS = 5 * 60;
export const PAST_DUE_1H_SECONDS = 60 * 60;

/** What the job needs. */
export interface DeletionJobDeps {
  readonly deletion: RecordDeletion;
  readonly clock: FeedbackClock;
}

/** Creates the consented-record deletion job (C12 `deletionJob`). */
export function createDeletionJob(deps: DeletionJobDeps): ScheduledJob {
  const { deletion, clock } = deps;

  async function deleteDue(now: number): Promise<{ deleted: number; failure?: Failure }> {
    let deleted = 0;
    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const result = await deletion.deleteDueRecords(now, MAX_DELETION_BATCH);
      if (!result.ok) return { deleted, failure: result };
      deleted += result.value;
      if (result.value < MAX_DELETION_BATCH) break;
    }
    return { deleted };
  }

  async function logGauges(now: number): Promise<void> {
    const [due5m, due1h, size, upkeep, offset] = await Promise.all([
      deletion.countDueRecords(now, PAST_DUE_5M_SECONDS),
      deletion.countDueRecords(now, PAST_DUE_1H_SECONDS),
      deletion.storeSize(),
      deletion.upkeep(),
      deletion.clockOffset(),
    ]);
    const ages = upkeep.ok
      ? upkeep.value.map((t) => t.cleanupAgeHours).filter((h): h is number => h !== null)
      : [];
    log("record-store.gauges", {
      step: DELETION_JOB_NAME,
      ...(due5m.ok ? { pastDue5m: due5m.value } : {}),
      ...(due1h.ok ? { pastDue1h: due1h.value } : {}),
      ...(size.ok
        ? {
            storeBytes: size.value.storeBytes,
            recordCount: size.value.recordCount,
            groupRowCount: size.value.groupRowCount,
          }
        : {}),
      ...(ages.length > 0 ? { cleanupAgeHours: Math.max(...ages.map(Math.floor)) } : {}),
      ...(offset.ok ? { clockOffsetSeconds: offset.value } : {}),
    });
  }

  async function runOnce(): Promise<Result<{ processed: number }>> {
    const now = clock.now();
    const ranAt = new Date(now).toISOString();
    const due = await deleteDue(now);
    let failure: Failure | undefined = due.failure;
    if (failure === undefined) {
      const old = await deletion.deleteOldRuns(now);
      if (!old.ok) failure = old;
    }
    if (failure === undefined) {
      const recorded = await deletion.recordDeletionRun({
        ranAt,
        recordsDeleted: due.deleted,
        status: "succeeded",
      });
      if (!recorded.ok) failure = recorded;
    } else {
      // Keep what was deleted and record the failed run if the store allows it (BR6.5).
      await deletion
        .recordDeletionRun({ ranAt, recordsDeleted: due.deleted, status: "failed" })
        .catch(() => undefined);
    }
    await logGauges(now).catch(() => undefined);
    if (failure !== undefined) {
      log("unit.failure", {
        code: failure.error.code,
        step: DELETION_JOB_NAME,
        reasonCode: isClockOutOfBounds(failure) ? "clock-out-of-bounds" : "deletion-failed",
      });
      return failure;
    }
    return ok({ processed: due.deleted });
  }

  return Object.freeze({
    name: DELETION_JOB_NAME,
    schedule: DELETION_JOB_SCHEDULE,
    intervalSeconds: DELETION_JOB_INTERVAL_SECONDS,
    async run(): Promise<Result<{ processed: number }>> {
      try {
        return await runOnce();
      } catch {
        log("unit.failure", {
          code: "INTERNAL",
          step: DELETION_JOB_NAME,
          reasonCode: "deletion-failed",
        });
        return internal("deletion run failed");
      }
    },
  });
}
