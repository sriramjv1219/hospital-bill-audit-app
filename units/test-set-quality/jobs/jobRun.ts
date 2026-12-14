import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { LogStep } from "@/contracts/server/log/events";
import { log } from "@/contracts/server/log/logger";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * One test-set job run's counts and its one log line (BR11.6; observability-design section 2,
 * `test_set_job_items_total`): the job name, items examined, changed and failed, and the outcome.
 * No staff ID, reference code, file name or content.
 */

/** The five jobs: three of Group 2 (code-generation Step 34) and two of Group 3 (Steps 48, 50). */
export const TEST_SET_JOB_NAMES = {
  quarantineSweep: "test-set-quarantine-sweep",
  withdrawalRetry: "test-set-withdrawal-retry",
  render: "test-set-render",
  promotionSettle: "test-set-promotion-settle",
  exportBuild: "test-set-export-build",
} as const satisfies Record<string, LogStep>;

/** The counts a job run keeps as it goes. */
export class JobCounts {
  examined = 0;
  changed = 0;
  failed = 0;
  /** True once a store call failed: the run is reported failed and the runner alerts. */
  storeFailed = false;

  /** Folds a store answer in: a failure is counted and marks the run failed. */
  store<T>(answer: Result<T>): answer is Result<T> & { ok: true } {
    if (answer.ok) return true;
    this.failed += 1;
    this.storeFailed = true;
    return false;
  }

  /** Writes the run's log line and answers the runner (BR11.6). */
  finish(step: LogStep): Result<{ processed: number }> {
    log("test-set.job", {
      step,
      itemsExamined: this.examined,
      itemsChanged: this.changed,
      itemsFailed: this.failed,
      testSetOutcome: this.storeFailed ? "failed" : "ok",
    });
    return this.storeFailed
      ? fail("STORE_UNAVAILABLE", "the test-set store failed during the run")
      : ok({ processed: this.changed });
  }
}
