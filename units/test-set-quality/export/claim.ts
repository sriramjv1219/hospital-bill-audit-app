import "@/units/test-set-quality/boundary";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { logFault } from "@/contracts/server/log/logger";
import {
  buildArchive,
  type BuilderDeps,
  type BuildOutcome,
} from "@/units/test-set-quality/export/builder";
import { JobCounts, TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";

/*
 * `test-set-export-build` (every minute, export role; security-design section 6; infrastructure
 * R-12; code-generation Step 50). Each run, in one claim transaction, first moves to `failed` each
 * stalled `building` archive that already had 3 claims (alert (j)), then claims one archive by
 * raising its generation, unless another build is making progress (one build at a time). It starts
 * the build as a background task and returns, so a long build never holds up the job runner. A
 * claim that takes over a stalled build raises alert (e): a build went 30 minutes with no progress.
 * With `storeClosed` it does nothing.
 */

/** A build with no progress for this long is taken over (security-design section 6). */
export const EXPORT_STALL_MS = 30 * 60 * 1000;
/** After this many claims a stalled archive is `failed` (R-12). */
export const MAX_EXPORT_ATTEMPTS = 3;

/** What the export job needs. */
export interface ExportJobDeps extends BuilderDeps {
  readonly storeClosed?: boolean;
}

/** The export-claim job, with its background builds visible to tests. */
export class ExportJob {
  private readonly tasks = new Set<Promise<void>>();
  /** How each finished build ended, oldest first (tests read it). */
  readonly outcomes: BuildOutcome[] = [];

  constructor(private readonly deps: ExportJobDeps) {}

  /** The scheduled job: every minute. */
  get job(): ScheduledJob {
    return {
      name: TEST_SET_JOB_NAMES.exportBuild,
      schedule: "every minute",
      intervalSeconds: 60,
      run: () => this.runOnce(),
    };
  }

  /** Resolves once every build started so far has ended (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.all([...this.tasks]);
  }

  /** Claims one archive and starts its build; never waits for the build. */
  async runOnce() {
    const counts = new JobCounts();
    if (this.deps.storeClosed) return counts.finish(TEST_SET_JOB_NAMES.exportBuild);
    const now = new Date(this.deps.clock.now()).toISOString();
    const claim = await this.deps.store.transaction("export", async (tx) =>
      ok(await tx.claimArchive(now, EXPORT_STALL_MS, MAX_EXPORT_ATTEMPTS)),
    );
    if (!counts.store(claim)) return counts.finish(TEST_SET_JOB_NAMES.exportBuild);
    // Alert (j): an archive moved to `failed` after its last claim stalled.
    if (claim.value.failed.length > 0) {
      counts.examined += claim.value.failed.length;
      counts.failed += claim.value.failed.length;
      raiseAlert("alert.test-set.export-failed", { count: claim.value.failed.length });
    }
    const claimed = claim.value.claimed;
    if (claimed) {
      counts.examined += 1;
      counts.changed += 1;
      // Alert (e): a claim that is not the first took over a build stalled for 30 minutes.
      if (claimed.attempts > 1) raiseAlert("alert.test-set.export-stale", { count: 1 });
      const task = buildArchive(this.deps, claimed).then(
        (outcome) => {
          this.outcomes.push(outcome);
        },
        (error: unknown) => {
          logFault("test-set.export", error, { step: TEST_SET_JOB_NAMES.exportBuild });
        },
      );
      this.tasks.add(task);
      void task.finally(() => this.tasks.delete(task));
    }
    return counts.finish(TEST_SET_JOB_NAMES.exportBuild);
  }
}
