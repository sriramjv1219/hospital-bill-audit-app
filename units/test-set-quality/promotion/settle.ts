import "@/units/test-set-quality/boundary";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import type { TestSetAccess, TestSetClock } from "@/units/test-set-quality/boundary";
import { JobCounts, TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";
import type { PromotionRecord } from "@/units/test-set-quality/model/runs";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * Settling a pending promotion record (functional-spec W9 state machine; BR8.12; reliability-design
 * section 3; code-generation Step 48). A record left pending by a time-out or a crash is settled
 * when it is read 2 minutes or more after it was written, and by the hourly
 * `test-set-promotion-settle` job: applied if the check is live with this record's ID, otherwise
 * failed with `not-applied`. rules-access refuses a record ID that was already used, so a late
 * duplicate `setCheckLive` can do nothing. When `promotionBasis` fails, the record stays pending.
 */

/** What settling needs. */
export interface SettleDeps {
  readonly store: TestSetStore;
  readonly access: TestSetAccess;
  readonly clock: TestSetClock;
  readonly storeClosed?: boolean;
}

/** A pending record is settled once it is this old (longer than the 30 s call limit; BR8.12). */
export const SETTLE_AFTER_MS = 2 * 60 * 1000;

/** The settled state of one record, or `pending` when it could not be settled now. */
export type SettleOutcome = "applied" | "not-applied" | "pending";

/**
 * Settles one pending record by asking rules-access whether its check went live with its ID. The
 * store write is conditional on the record still being pending, so two settles never disagree.
 */
export async function settleOne(
  deps: SettleDeps,
  record: PromotionRecord,
  role: "app" | "job",
): Promise<Result<SettleOutcome>> {
  const basis = await deps.access.promotionBasis({
    checkId: record.checkId,
    sinceVersion: record.ruleLibraryVersion,
  });
  if (!basis.ok) return ok("pending");
  const live =
    basis.value.checkState === "live" && basis.value.promotionRecordId === record.promotionId;
  const at = new Date(deps.clock.now()).toISOString();
  const written = await deps.store.transaction(role, async (tx) =>
    ok(
      await tx.settlePromotion(
        record.promotionId,
        live ? "applied" : "failed",
        live ? undefined : "not-applied",
        at,
      ),
    ),
  );
  if (!written.ok) return written;
  const outcome: SettleOutcome = live ? "applied" : "not-applied";
  log("test-set.promotion", { checkId: record.checkId, testSetOutcome: outcome });
  return ok(outcome);
}

/** One run of the settle job: every record pending 2 minutes or more (BR8.12; alert (d)). */
export async function runPromotionSettle(deps: SettleDeps): Promise<Result<{ processed: number }>> {
  const counts = new JobCounts();
  if (deps.storeClosed) return counts.finish(TEST_SET_JOB_NAMES.promotionSettle);
  const before = new Date(deps.clock.now() - SETTLE_AFTER_MS).toISOString();
  const due = await deps.store.transaction("job", async (tx) =>
    ok(await tx.pendingPromotionsBefore(before)),
  );
  if (!counts.store(due)) return counts.finish(TEST_SET_JOB_NAMES.promotionSettle);
  let stillPending = 0;
  for (const record of due.value) {
    counts.examined += 1;
    const settled = await settleOne(deps, record, "job");
    if (!counts.store(settled)) {
      stillPending += 1;
      continue;
    }
    if (settled.value === "pending") stillPending += 1;
    else counts.changed += 1;
  }
  // Alert (d): a record still pending after a settle run.
  if (stillPending > 0) raiseAlert("alert.test-set.promotion-pending", { count: stillPending });
  return counts.finish(TEST_SET_JOB_NAMES.promotionSettle);
}

/** The settle step as a scheduled job: hourly, job role. */
export function promotionSettleJob(deps: SettleDeps): ScheduledJob {
  return {
    name: TEST_SET_JOB_NAMES.promotionSettle,
    schedule: "every hour",
    intervalSeconds: 3600,
    run: () => runPromotionSettle(deps),
  };
}
