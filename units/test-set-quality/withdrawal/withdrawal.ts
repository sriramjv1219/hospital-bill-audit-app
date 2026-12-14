import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, StaffId, TestBillId } from "@/contracts/types/ids";
import type { WithdrawalAnswer } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { WithdrawByReferenceCodeInput, WithdrawInput } from "@/contracts/server/schemas/operations";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import type { WithdrawalRecord } from "@/units/test-set-quality/model/entities";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import { withdrawalPlan } from "@/units/test-set-quality/model/withdrawal";
import {
  authorize,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * Withdrawal (functional-spec W7; BR6.1 to BR6.6; security-design sections 6 and 7; reliability
 * design section 7; code-generation Step 32). Three entry points: one bill, every bill of the
 * consent a reference code names, and every bill of a consent (the restore and the by-code route
 * use it). Each bill's records change in one transaction: the archives that name it are locked
 * first, in exportId order (R-03), then the bill; its content goes, the kept attributes stay, its
 * archives and open uploads are set `withdrawn`, the WithdrawalRecord and the queued file keys are
 * inserted. The web app then deletes the files in the same request; anything that fails is left to
 * the hourly retry, which also records that the caches are cleared and the withdrawal complete
 * (the web app may only insert a withdrawal, security-design section 14).
 *
 * The "caches" are the rendered pictures and upload chunks: both are among the queued keys, and no
 * other copy of bill content exists (ground rules). Accuracy runs that included the bill are marked
 * for the dashboard by Group 3 (BR7.2), which builds the runs.
 */

/** What withdrawal needs. */
export interface WithdrawalDeps extends OperationDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
}

/** What the record and file changes need, without any access check (the restore uses it). */
export type WithdrawalWork = Pick<WithdrawalDeps, "store" | "files" | "clock">;

/** One bill to withdraw, with who asked and who processed it. */
export interface WithdrawalRequest {
  readonly testBillId: TestBillId;
  readonly processedBy: StaffId;
  readonly requestedBy: WithdrawalRecord["requestedBy"];
}

/** What one bill's records transaction made: its answer and the keys to delete now. */
interface Withdrawn {
  readonly answer: WithdrawalAnswer;
  readonly keys: readonly string[];
}

const answerOf = (w: WithdrawalRecord): WithdrawalAnswer => ({
  withdrawalId: w.withdrawalId,
  testBillId: w.testBillId,
  backupExpiresAt: w.backupExpiresAt,
});

/**
 * One bill's records, inside the caller's transaction (BR6.1). A bill already withdrawn answers its
 * existing record and queues nothing; a missing bill is NOT_FOUND.
 */
export async function withdrawInTx(
  tx: TestSetTx,
  request: WithdrawalRequest,
  now: number,
): Promise<Result<Withdrawn>> {
  // The archive locks come first, in exportId order, so a withdrawal and a build's final step run
  // one after the other (R-03); the bill's own lock comes next.
  const archives = await tx.lockArchivesOfBill(request.testBillId);
  const bill = await tx.bill(request.testBillId, { forUpdate: true });
  if (!bill) return fail("NOT_FOUND", "no such test bill");
  if (bill.state === "withdrawn") {
    const earlier = await tx.withdrawal(bill.testBillId);
    if (!earlier) return fail("NOT_FOUND", "no withdrawal record");
    return ok({ answer: answerOf(earlier), keys: [] });
  }
  const planned = withdrawalPlan({
    bill,
    files: await tx.billFiles(bill.testBillId),
    archives,
    uploads: await tx.openUploads(bill.testBillId),
    withdrawalId: newRecordId("withdrawal"),
    processedBy: request.processedBy,
    requestedBy: request.requestedBy,
    now,
  });
  if (!planned.ok) return planned;
  const plan = planned.value;
  const at = plan.withdrawal.withdrawnAt;
  await tx.deleteBillContent(bill.testBillId);
  await tx.updateBill(plan.bill);
  for (const archive of plan.archives) {
    await tx.closeArchive(archive.exportId, "withdrawn", at);
    await tx.insertDeletionEvent({
      eventId: newRecordId("deletionEvent"),
      testBillId: bill.testBillId,
      kind: "archive-withdrawn",
      at,
    });
  }
  for (const upload of plan.uploads) await tx.closeUpload(upload.uploadId, "withdrawn", at);
  await tx.insertWithdrawal(plan.withdrawal);
  await tx.queueDeletions(
    plan.keys.map((key) => ({
      key,
      withdrawalId: plan.withdrawal.withdrawalId,
      testBillId: bill.testBillId,
      queuedAt: at,
      attempts: 0,
    })),
  );
  return ok({ answer: answerOf(plan.withdrawal), keys: plan.keys });
}

/**
 * Deletes queued keys now, best effort (reliability-design section 7). A failure is counted and left
 * queued for the hourly retry, which removes the rows once each delete is confirmed.
 */
export async function deleteNow(
  files: ObjectStore,
  keys: readonly string[],
  kind: "withdrawal" | "redaction",
): Promise<{ deleted: number; failed: number }> {
  const results = await Promise.all(keys.map((key) => files.delete(key)));
  const failed = results.filter((r) => !r.ok).length;
  const deleted = results.length - failed;
  if (deleted > 0) log("test-set.files-deleted", { testSetOutcome: kind, count: deleted });
  if (failed > 0) log("test-set.file-delete-failed", { testSetOutcome: kind, count: failed });
  return { deleted, failed };
}

/** A whole consent to withdraw: every bill it backs, read inside the same transaction. */
export interface ConsentWithdrawal {
  readonly consentId: ContributorConsentId;
  readonly processedBy: StaffId;
  readonly requestedBy: WithdrawalRecord["requestedBy"];
}

/**
 * Withdraws bills in one transaction, then deletes their files. With `consent`, every bill of that
 * consent is added inside the transaction and the consent is marked withdrawn there too.
 */
export async function applyWithdrawals(
  deps: WithdrawalWork,
  requests: readonly WithdrawalRequest[],
  consent?: ConsentWithdrawal,
): Promise<Result<readonly WithdrawalAnswer[]>> {
  const now = deps.clock.now();
  const done = await deps.store.transaction("app", async (tx) => {
    const all = [...requests];
    if (consent) {
      for (const bill of await tx.billsOfConsent(consent.consentId)) {
        if (all.some((r) => r.testBillId === bill.testBillId)) continue;
        all.push({
          testBillId: bill.testBillId,
          processedBy: consent.processedBy,
          requestedBy: consent.requestedBy,
        });
      }
    }
    const made: Withdrawn[] = [];
    for (const request of all) {
      const one = await withdrawInTx(tx, request, now);
      if (!one.ok) return one;
      made.push(one.value);
    }
    if (consent) await tx.withdrawConsent(consent.consentId, new Date(now).toISOString());
    return ok(made);
  });
  if (!done.ok) return done;
  for (const w of done.value) {
    if (w.keys.length === 0) continue;
    log("test-set.withdrawn", { testBillId: w.answer.testBillId, count: w.keys.length });
    await deleteNow(deps.files, w.keys, "withdrawal");
  }
  return ok(done.value.map((w) => w.answer));
}

/**
 * Every bill of a consent that is not yet withdrawn, whatever its state, and the consent marked
 * withdrawn so it backs no new bill (BR6.6). No access check: callers make theirs first.
 */
export async function withdrawConsentBills(
  deps: WithdrawalWork,
  consentId: ContributorConsentId,
  processedBy: StaffId,
  requestedBy: WithdrawalRecord["requestedBy"],
): Promise<Result<readonly WithdrawalAnswer[]>> {
  return applyWithdrawals(deps, [], { consentId, processedBy, requestedBy });
}

/**
 * Withdraws one bill (BR6.1, BR6.4). With a reference code it is the contributor's request and the
 * code must be the bill's consent's (BR6.6); without one staff withdraw it. The access-log entry
 * (write, target type withdrawal, the bill ID) is written first; if it cannot be, nothing changes.
 */
export function withdraw(deps: WithdrawalDeps, raw: unknown): Promise<Result<WithdrawalAnswer>> {
  return runOperation(deps, "withdraw", async () => {
    const input = parse(WithdrawInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "withdrawal",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    if (i.referenceCode !== undefined) {
      const code = i.referenceCode;
      const matches = await deps.store.transaction("app", async (tx) => {
        const consent = await tx.consentByCode(code);
        const bill = await tx.bill(i.testBillId);
        return ok(
          consent !== undefined && bill?.contributorConsentId === consent.contributorConsentId,
        );
      });
      if (!matches.ok) return matches;
      if (!matches.value) return fail("NOT_FOUND", "no bill of that reference code");
    }
    const answers = await applyWithdrawals(deps, [
      {
        testBillId: i.testBillId,
        processedBy: i.staffId,
        requestedBy: i.referenceCode !== undefined ? "contributor" : "staff",
      },
    ]);
    if (!answers.ok) return answers;
    const [answer] = answers.value;
    return answer ? ok(answer) : fail("NOT_FOUND", "no such test bill");
  });
}

/**
 * Withdraws every bill of the consent a reference code names, and marks the consent withdrawn
 * (BR6.6). Ops with a recent second factor. The first access-log entry is written before the code is
 * looked up; then one entry per bill, all before any change.
 */
export function withdrawByReferenceCode(
  deps: WithdrawalDeps,
  raw: unknown,
): Promise<Result<{ withdrawals: readonly WithdrawalAnswer[] }>> {
  return runOperation(deps, "withdrawByReferenceCode", async () => {
    const input = parse(WithdrawByReferenceCodeInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "withdrawal",
      stepUp: { ...(i.staffSessionId ? { staffSessionId: i.staffSessionId } : {}) },
    });
    if (!allowed.ok) return allowed;
    const found = await deps.store.transaction("app", async (tx) => {
      const consent = await tx.consentByCode(i.referenceCode);
      if (!consent) return fail("NOT_FOUND", "no consent has that reference code");
      return ok({ consent, bills: await tx.billsOfConsent(consent.contributorConsentId) });
    });
    if (!found.ok) return found;
    for (const bill of found.value.bills) {
      if (bill.state === "withdrawn") continue;
      const each = await authorize(deps, {
        staffId: i.staffId,
        roles: OPS,
        action: "write",
        targetType: "withdrawal",
        targetId: bill.testBillId,
      });
      if (!each.ok) return each;
    }
    const answers = await withdrawConsentBills(
      deps,
      found.value.consent.contributorConsentId,
      i.staffId,
      "contributor",
    );
    return answers.ok ? ok({ withdrawals: answers.value }) : answers;
  });
}
