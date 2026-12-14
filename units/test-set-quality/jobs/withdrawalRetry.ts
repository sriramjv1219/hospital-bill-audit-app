import "@/units/test-set-quality/boundary";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import type { TestSetClock } from "@/units/test-set-quality/boundary";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { JobCounts, TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * `test-set-withdrawal-retry` (hourly, job role; BR6.2; reliability-design section 7; NFR3.6;
 * code-generation Step 34). It works through every queued file deletion: each key is deleted (a
 * missing object counts as done) and its row removed once the delete is confirmed; a failed delete
 * raises the row's `attempts` and waits for the next run. A withdrawal with no row left has had its
 * files and caches cleared: the job records `cachesClearedAt` and `completedAt`, the only change the
 * job role may make to it. It then writes the gauges `test_set_withdrawals_open` and
 * `test_set_withdrawal_oldest_age_s`, and alerts when the oldest open withdrawal is over 24 hours
 * old (alert (c)). With `storeClosed` it does nothing.
 */

/** What the retry needs. */
export interface RetryDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly clock: TestSetClock;
  readonly storeClosed?: boolean;
}

/** Keys taken per store read. */
export const RETRY_BATCH = 500;
/** The most keys one run works through; the rest wait for the next run. */
export const RETRY_RUN_LIMIT = 20_000;
/** The withdrawal hard limit (observability-design section 3, alert (c)). */
export const WITHDRAWAL_ALERT_AGE_MS = 24 * 60 * 60 * 1000;

/** One run of the retry. */
export async function runWithdrawalRetry(deps: RetryDeps) {
  const counts = new JobCounts();
  if (deps.storeClosed) return counts.finish(TEST_SET_JOB_NAMES.withdrawalRetry);
  const now = deps.clock.now();
  const at = new Date(now).toISOString();
  // Keys whose delete failed this run are skipped by the next read of the same run.
  const failedThisRun = new Set<string>();
  while (counts.examined < RETRY_RUN_LIMIT) {
    const limit = RETRY_BATCH + failedThisRun.size;
    const page = await deps.store.transaction("job", async (tx) =>
      ok(await tx.pendingDeletions(limit)),
    );
    if (!counts.store(page)) break;
    const todo = page.value.filter((p) => !failedThisRun.has(p.key));
    if (todo.length === 0) break;
    const done: string[] = [];
    const failed: string[] = [];
    for (const row of todo) {
      counts.examined += 1;
      const deleted = await deps.files.delete(row.key);
      (deleted.ok ? done : failed).push(row.key);
    }
    const saved = await deps.store.transaction("job", async (tx) => {
      await tx.removeDeletions(done);
      await tx.raiseDeletionAttempts(failed);
      return ok(undefined);
    });
    if (!counts.store(saved)) break;
    counts.changed += done.length;
    counts.failed += failed.length;
    for (const key of failed) failedThisRun.add(key);
    if (done.length > 0)
      log("test-set.files-deleted", { testSetOutcome: "withdrawal", count: done.length });
    if (failed.length > 0) {
      log("test-set.file-delete-failed", { testSetOutcome: "withdrawal", count: failed.length });
    }
    if (page.value.length < limit) break; // nothing more is queued
  }
  const finished = await deps.store.transaction("job", async (tx) => {
    let completed = 0;
    const stillOpen: number[] = [];
    for (const w of await tx.openWithdrawals()) {
      if ((await tx.pendingOfWithdrawal(w.withdrawalId)).length > 0) {
        stillOpen.push(Date.parse(w.withdrawnAt));
        continue;
      }
      await tx.completeWithdrawal(w.withdrawalId, {
        cachesClearedAt: w.cachesClearedAt ?? at,
        completedAt: at,
      });
      completed += 1;
    }
    return ok({ completed, stillOpen });
  });
  if (counts.store(finished)) {
    counts.changed += finished.value.completed;
    const oldest = finished.value.stillOpen.length ? Math.min(...finished.value.stillOpen) : now;
    const ageMs = Math.max(0, now - oldest);
    log("test-set.gauges", {
      withdrawalsOpen: finished.value.stillOpen.length,
      withdrawalOldestAgeS: Math.floor(ageMs / 1000),
    });
    if (ageMs > WITHDRAWAL_ALERT_AGE_MS) {
      raiseAlert("alert.test-set.withdrawal-incomplete", {
        count: finished.value.stillOpen.length,
      });
    }
  }
  return counts.finish(TEST_SET_JOB_NAMES.withdrawalRetry);
}

/** The retry as a scheduled job: hourly. */
export function withdrawalRetryJob(deps: RetryDeps): ScheduledJob {
  return {
    name: TEST_SET_JOB_NAMES.withdrawalRetry,
    schedule: "every hour",
    intervalSeconds: 3600,
    run: () => runWithdrawalRetry(deps),
  };
}
