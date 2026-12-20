import "@/units/test-set-quality/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { StaffSessionId } from "@/contracts/types/ids";
import type { PromotionBasis, PromotionView } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import {
  PromoteInput,
  PromotionRefInput,
  TestSetStaffInput,
} from "@/contracts/server/schemas/operations";
import {
  PRECISION_TARGETS,
  basisChanged,
  gate,
  realBillsOf,
  withdrawnSinceOf,
  type AccuracyRunRecord,
  type PromotionRecord,
} from "@/units/test-set-quality/model/runs";
import {
  authorize,
  instantOf,
  LABELLERS,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import { SETTLE_AFTER_MS, settleOne } from "@/units/test-set-quality/promotion/settle";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * Promoting a check (functional-spec W9; BR8.1 to BR8.12; reliability-design sections 2 and 3;
 * security-design section 8; code-generation Step 48). The two-read sequence:
 *
 *   1. basis 1 = promotionBasis(check, the run's library version);
 *   2. the gate: any shortfall answers PROMOTION_GATE_FAILED with every one, and writes nothing;
 *   3. the pending record (one per check; a second is LIBRARY_BUSY);
 *   4. basis 2, read again;
 *   5. if the version in force, changedSinceRun or the check's state differ: failed `basis-changed`;
 *   6. else setCheckLive with expectedVersionInForce = basis 2's version, waiting at most 30 s:
 *      applied; LIBRARY_CHANGED is failed `basis-changed`; another refusal is failed with its code;
 *      a time-out or an unknown answer leaves the record pending for the settle step.
 *
 * Only this module calls setCheckLive (ESLint; TS-9 of rules-access).
 */

/** What a promotion needs. */
export interface PromotionDeps extends OperationDeps {
  readonly store: TestSetStore;
  /** The longest wait for setCheckLive (BR8.7): 30 s; tests pass a shorter one. */
  readonly setCheckLiveTimeoutMs?: number;
}

/** The longest wait for rules-access's `setCheckLive` (BR8.7). */
export const SET_CHECK_LIVE_TIMEOUT_MS = 30_000;

/** Answers of setCheckLive after which it is not known whether the check went live. */
const UNKNOWN_OUTCOME: readonly ErrorCode[] = [
  "STORE_UNAVAILABLE",
  "INTERNAL",
  "SERVICE_UNAVAILABLE",
];

/** The class of a declared check (CN-46), or `undefined` for a check that is not declared. */
export function classOf(checkId: string) {
  return CHECK_DECLARATIONS.find((d) => d.checkId === checkId)?.checkClass;
}

/** The staff view of a record (BR6.7, AC9.3.3): its own counts, and its run's withdrawn bills. */
export function viewOf(record: PromotionRecord, withdrawnSince: number): PromotionView {
  return {
    promotionId: record.promotionId,
    checkId: record.checkId,
    accuracyRunId: record.accuracyRunId,
    ruleLibraryVersion: record.ruleLibraryVersion,
    realBillsInRun: record.realBillsInRun,
    checkClass: record.checkClass,
    target: record.target,
    billsWithError: record.billsWithError,
    billsWithout: record.billsWithout,
    measuredPrecision: record.measuredPrecision,
    state: record.status,
    ...(record.failedReason ? { failureCode: record.failedReason } : {}),
    promotedBy: record.promotedBy,
    requestedAt: record.requestedAt,
    ...(record.settledAt ? { settledAt: record.settledAt } : {}),
    withdrawnSince,
  };
}

/** Runs `call`, or answers `timeout` after `ms` (the call itself is not stopped). */
async function within<T>(ms: number, call: Promise<T>): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Reads a record with its run's withdrawn bills, as a view. */
async function viewById(deps: PromotionDeps, promotionId: PromotionRecord["promotionId"]) {
  return deps.store.transaction("app", async (tx) => {
    const record = await tx.promotion(promotionId);
    if (!record) return fail("NOT_FOUND", "no such promotion record");
    const run = await tx.run(record.accuracyRunId);
    const withdrawn = new Set(await tx.withdrawnBillIds());
    return ok(viewOf(record, run ? withdrawnSinceOf(run, withdrawn) : 0));
  });
}

/** Marks a pending record settled; a store failure leaves it pending for the settle step. */
async function settleAs(
  deps: PromotionDeps,
  record: PromotionRecord,
  status: "applied" | "failed",
  reason?: string,
): Promise<void> {
  const at = instantOf(deps.clock);
  const written = await deps.store.transaction("app", async (tx) =>
    ok(await tx.settlePromotion(record.promotionId, status, reason, at)),
  );
  log("test-set.promotion", {
    checkId: record.checkId,
    testSetOutcome: written.ok ? (status === "applied" ? "applied" : reason) : "pending",
  });
}

/** The basis read, with rules-access's refusal passed on (BR8.11). */
async function basisOf(deps: PromotionDeps, run: AccuracyRunRecord, checkId: string) {
  return deps.access.promotionBasis({
    checkId: checkId as PromotionRecord["checkId"],
    sinceVersion: run.ruleLibraryVersion,
  });
}

/** W9: promotes one check on one run (BR8.1 to BR8.12). */
export function promote(deps: PromotionDeps, raw: unknown): Promise<Result<PromotionView>> {
  return runOperation(deps, "promote", async () => {
    const input = parse(PromoteInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    // BR8.1: ops with a recent second factor, before anything is read.
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "promotion",
      stepUp: { ...(i.staffSessionId ? { staffSessionId: i.staffSessionId } : {}) },
    });
    if (!allowed.ok) return allowed;
    const checkClass = classOf(i.checkId);
    if (!checkClass) return fail("NOT_FOUND", "the check is not declared");

    // BR8.8: a pending record is settled first; one too young to settle (a call may still be in
    // flight) or still pending afterwards refuses the request.
    const pending = await deps.store.transaction("app", async (tx) =>
      ok(await tx.pendingPromotionOf(i.checkId)),
    );
    if (!pending.ok) return pending;
    if (pending.value) {
      const old = Date.parse(pending.value.requestedAt) <= deps.clock.now() - SETTLE_AFTER_MS;
      const settled = old ? await settleOne(deps, pending.value, "app") : ok("pending" as const);
      if (!settled.ok || settled.value === "pending")
        return fail("LIBRARY_BUSY", "a promotion of this check is still pending");
    }

    const facts = await deps.store.transaction("app", async (tx) => {
      const run = await tx.run(i.accuracyRunId);
      if (!run) return fail("NOT_FOUND", "no such run");
      const runs = await tx.runs();
      const bills = await tx.billsByIds([...new Set(run.perBill.map((b) => b.testBillId))]);
      const sources = new Map(bills.map((b) => [b.testBillId as string, b]));
      return ok({
        run,
        otherRuns: runs.filter((r) => r.accuracyRunId !== run.accuracyRunId),
        realBills: realBillsOf(run, sources),
      });
    });
    if (!facts.ok) return facts;
    const { run } = facts.value;

    // 1. Basis 1, and 2. the gate (BR8.2 to BR8.6, BR8.10): every shortfall, nothing written.
    const first = await basisOf(deps, run, i.checkId);
    if (!first.ok) return first;
    const shortfalls = gate({
      checkId: i.checkId,
      checkClass,
      run,
      otherRuns: facts.value.otherRuns,
      realBills: facts.value.realBills,
      basis: first.value,
    });
    if (shortfalls.length > 0) {
      log("test-set.promotion", { checkId: i.checkId, testSetOutcome: "PROMOTION_GATE_FAILED" });
      return {
        ...fail("PROMOTION_GATE_FAILED", "the check did not pass its test-set gate"),
        details: { shortfalls },
      };
    }

    // 3. The pending record: both counts, the precision, the target, the class, the version in
    // force and the run's real bills (BR8.7).
    const measured = run.perCheck.find((c) => c.checkId === i.checkId)!;
    const record: PromotionRecord = {
      promotionId: newId("PromotionId") as PromotionRecord["promotionId"],
      checkId: i.checkId,
      accuracyRunId: run.accuracyRunId,
      ruleLibraryVersion: first.value.versionInForce,
      realBillsInRun: facts.value.realBills,
      checkClass,
      target: PRECISION_TARGETS[checkClass],
      billsWithError: measured.billsWithError,
      billsWithout: measured.billsWithout,
      measuredPrecision: measured.precision,
      status: "pending",
      promotedBy: i.staffId,
      requestedAt: instantOf(deps.clock),
    };
    const written = await deps.store.transaction("app", async (tx) => {
      await tx.insertPromotion(record);
      return ok(undefined);
    });
    if (!written.ok) return written;
    log("test-set.promotion", { checkId: i.checkId, testSetOutcome: "pending" });

    await setLive(deps, record, run.ruleLibraryVersion, first.value, i.staffSessionId);
    return viewById(deps, record.promotionId);
  });
}

/** Steps 4 to 6: the second read, then setCheckLive or `basis-changed` (reliability-design 2). */
async function setLive(
  deps: PromotionDeps,
  record: PromotionRecord,
  sinceVersion: string,
  first: PromotionBasis,
  staffSessionId: StaffSessionId | undefined,
): Promise<void> {
  const second = await deps.access.promotionBasis({ checkId: record.checkId, sinceVersion });
  if (!second.ok) return settleAs(deps, record, "failed", second.error.code);
  if (basisChanged(first, second.value)) return settleAs(deps, record, "failed", "basis-changed");
  const answer = await within(
    deps.setCheckLiveTimeoutMs ?? SET_CHECK_LIVE_TIMEOUT_MS,
    deps.access.setCheckLive({
      staffId: record.promotedBy,
      ...(staffSessionId ? { staffSessionId } : {}),
      checkId: record.checkId,
      promotionRecordId: record.promotionId,
      expectedVersionInForce: second.value.versionInForce,
    }),
  );
  // A time-out, or an answer that does not say whether the check went live: left pending (BR8.7).
  if (answer === "timeout") return;
  if (answer.ok) return settleAs(deps, record, "applied");
  if (UNKNOWN_OUTCOME.includes(answer.error.code)) return;
  return settleAs(
    deps,
    record,
    "failed",
    answer.error.code === "LIBRARY_CHANGED" ? "basis-changed" : answer.error.code,
  );
}

/** Every promotion record, newest first, each with its run's withdrawn bills (BR6.7). */
export function listPromotions(
  deps: PromotionDeps,
  raw: unknown,
): Promise<Result<{ promotions: readonly PromotionView[] }>> {
  return runOperation(deps, "listPromotions", async () => {
    const input = parse(TestSetStaffInput, raw);
    if (!input.ok) return input;
    const allowed = await authorize(deps, {
      staffId: input.value.staffId,
      roles: LABELLERS,
      action: "list",
      targetType: "promotion",
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const records = await tx.promotions();
      const runs = new Map((await tx.runs()).map((r) => [r.accuracyRunId as string, r]));
      const withdrawn = new Set(await tx.withdrawnBillIds());
      return ok({
        promotions: records.map((p) => {
          const run = runs.get(p.accuracyRunId);
          return viewOf(p, run ? withdrawnSinceOf(run, withdrawn) : 0);
        }),
      });
    });
  });
}

/** One record; a pending one 2 minutes or more old is settled first (BR8.12, AC9.3.3). */
export function readPromotion(deps: PromotionDeps, raw: unknown): Promise<Result<PromotionView>> {
  return runOperation(deps, "readPromotion", async () => {
    const input = parse(PromotionRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "promotion",
      targetId: i.promotionId,
    });
    if (!allowed.ok) return allowed;
    const found = await deps.store.transaction("app", async (tx) =>
      ok(await tx.promotion(i.promotionId)),
    );
    if (!found.ok) return found;
    if (!found.value) return fail("NOT_FOUND", "no such promotion record");
    if (
      found.value.status === "pending" &&
      Date.parse(found.value.requestedAt) <= deps.clock.now() - SETTLE_AFTER_MS
    )
      await settleOne(deps, found.value, "app");
    return viewById(deps, i.promotionId);
  });
}
