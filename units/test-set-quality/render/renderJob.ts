import "@/units/test-set-quality/boundary";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { newId } from "@/contracts/server/ids/newId";
import { ok } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import type { TestSetClock } from "@/units/test-set-quality/boundary";
import { quarantineOriginalKey, quarantineRenderKey } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { JobCounts, TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";
import { MAX_RENDER_ATTEMPTS, RENDER_CLAIM_MS } from "@/units/test-set-quality/model/sweep";
import type { Renderer } from "@/units/test-set-quality/render/pool";
import type { RenderClaim, TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * `test-set-render` (every minute, render role; security-design section 5; infrastructure R-12;
 * code-generation Step 34). Each run claims one PDF original that is not fully drawn, has no claim
 * younger than 10 minutes and fewer than 3 claims, starts a background task and returns, so a
 * long render never holds up the job runner. The task draws the remaining pages in order, writes
 * each picture, raises `pagesRendered` and refreshes the claim. After each write it re-reads the
 * row: if the original is gone (redacted, expired or withdrawn meanwhile) it deletes the picture it
 * just wrote and stops. A task that dies leaves its claim to expire; the original is claimed again
 * after 10 minutes, and after 3 claims it is counted as given up. With `storeClosed` it does
 * nothing.
 */

/** What the render job needs. */
export interface RenderJobDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly renderer: Renderer;
  readonly clock: TestSetClock;
  readonly storeClosed?: boolean;
}

/** The render job, with its background tasks visible to tests. */
export class RenderJob {
  private readonly tasks = new Set<Promise<void>>();

  constructor(private readonly deps: RenderJobDeps) {}

  /** The scheduled job: every minute. */
  get job(): ScheduledJob {
    return {
      name: TEST_SET_JOB_NAMES.render,
      schedule: "every minute",
      intervalSeconds: 60,
      run: () => this.runOnce(),
    };
  }

  /** Resolves once every task started so far has ended (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.tasks.size > 0) await Promise.all([...this.tasks]);
  }

  /** Claims one original and starts its task; never waits for the task. */
  async runOnce() {
    const counts = new JobCounts();
    if (this.deps.storeClosed) return counts.finish(TEST_SET_JOB_NAMES.render);
    const now = this.deps.clock.now();
    const claimed = await this.deps.store.transaction("render", async (tx) =>
      ok(await tx.claimRender(new Date(now).toISOString(), RENDER_CLAIM_MS, MAX_RENDER_ATTEMPTS)),
    );
    if (counts.store(claimed) && claimed.value) {
      counts.examined = 1;
      counts.changed = 1;
      const task = this.render(claimed.value).catch((error: unknown) => {
        logFault("test-set.render", error, { step: TEST_SET_JOB_NAMES.render });
      });
      this.tasks.add(task);
      void task.finally(() => this.tasks.delete(task));
    }
    return counts.finish(TEST_SET_JOB_NAMES.render);
  }

  /** Draws the claimed original's remaining pages, one at a time. */
  private async render(claim: RenderClaim): Promise<void> {
    const { store, files, renderer, clock } = this.deps;
    const source = await files.getBytes(
      quarantineOriginalKey(claim.testBillId, claim.fileFormat),
      25_000_000,
    );
    if (!source.ok) return;
    for (let page = claim.pagesRendered + 1; page <= claim.pageCount; page += 1) {
      const drawn = await renderer.page(
        source.value,
        page,
        `req_${newId("JobId").slice("job_".length)}`,
      );
      if (!drawn.ok || drawn.value.outcome !== "ok" || !drawn.value.png) {
        log("test-set.render", {
          testBillId: claim.testBillId,
          testSetOutcome: drawn.ok ? drawn.value.outcome : "failed",
        });
        return; // the claim expires and the original is tried again
      }
      const key = quarantineRenderKey(claim.testBillId, page);
      const written = await files.put(key, drawn.value.png, { contentType: "image/png" });
      if (!written.ok) return;
      const recorded = await store.transaction("render", async (tx) =>
        ok(await tx.recordRendered(claim.testBillId, page, new Date(clock.now()).toISOString())),
      );
      if (!recorded.ok) return;
      if (!recorded.value) {
        // The original went while this page was drawn: its picture must not outlive it.
        await files.delete(key);
        return;
      }
    }
  }
}
