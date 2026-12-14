import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ExportId, StaffId, TestBillId, UploadId } from "@/contracts/types/ids";
import { ids } from "@/contracts/server/schemas/primitives";
import { ok } from "@/contracts/server/errors/result";
import type { TestSetClock } from "@/units/test-set-quality/boundary";
import { billPrefix, quarantinePrefix, SWEPT_PREFIXES } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import {
  accessLogAfter,
  lostInRestore,
  restoreOrphan,
  returnToCheck,
} from "@/units/test-set-quality/model/restore";
import { idsNamed } from "@/units/test-set-quality/model/sweep";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";
import { applyWithdrawals } from "@/units/test-set-quality/withdrawal/withdrawal";

/*
 * The automated part of the restore checklist (reliability-design section 8, steps 2 to 6; BR6.3;
 * code-generation Step 34). Step 1 (closing the store with TEST_SET_STORE_CLOSED=1 and restoring
 * the backups) and step 7 (opening it again) stay with a person. Run it only while the store is
 * closed: unlike the hourly sweep it has no grace period. The steps:
 *   2. re-apply every WithdrawalRecord (the bill withdrawn again if a restore brought it back, and
 *      every restored object under the bill's prefixes deleted) and every DeletionEvent (a bill it
 *      names that is back is deleted again, with its beta consent);
 *   3. apply every withdrawal in the access-log copy after the backup time;
 *   4. delete each bill awaiting redaction whose original is gone, with its consent and a
 *      `lost-in-restore` DeletionEvent;
 *   5. return to awaiting the check every in-set real bill checked after the backup time;
 *   6. delete every object with no matching row, and everything under `exports/`.
 * Synthetic stores only until hosting is chosen.
 */

/** What the restore needs: the restored store, the restored file area and a clock. */
export interface RestoreDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly clock: TestSetClock;
}

/** What the restore changed, by step. */
export interface RestoreReport {
  readonly withdrawalsReapplied: number;
  readonly deletionsReapplied: number;
  readonly withdrawalsFromAccessLog: number;
  readonly lostInRestore: number;
  readonly returnedToCheck: number;
  readonly objectsDeleted: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

async function deletePrefixes(
  files: ObjectStore,
  prefixes: readonly string[],
): Promise<Result<number>> {
  let deleted = 0;
  for (const prefix of prefixes) {
    const listed = await files.list(prefix);
    if (!listed.ok) return listed;
    for (const key of listed.value) {
      const answer = await files.delete(key);
      if (!answer.ok) return answer;
      deleted += 1;
    }
  }
  return ok(deleted);
}

/** Deletes a bill and, for a beta bill, its consent, with a deletion event of `kind`. */
async function deleteBillRows(
  tx: TestSetTx,
  testBillId: TestBillId,
  kind: "lost-in-restore" | undefined,
  at: string,
): Promise<boolean> {
  const bill = await tx.bill(testBillId, { forUpdate: true });
  if (!bill) return false;
  await tx.deleteBill(testBillId);
  if (bill.source === "beta" && bill.contributorConsentId) {
    await tx.deleteConsent(bill.contributorConsentId);
  }
  if (kind) {
    await tx.insertDeletionEvent({ eventId: newRecordId("deletionEvent"), testBillId, kind, at });
  }
  return true;
}

/** Steps 2 to 6 of the restore checklist. */
export async function restoreTestSet(
  deps: RestoreDeps,
  input: { readonly backupAt: string; readonly accessLogLines: readonly unknown[] },
): Promise<Result<RestoreReport>> {
  const now = deps.clock.now();
  const at = iso(now);

  // Step 2: withdrawals and deletion events recorded in the restored store.
  const recorded = await deps.store.transaction("app", async (tx) =>
    ok({ withdrawals: await tx.withdrawals(), events: await tx.deletionEvents() }),
  );
  if (!recorded.ok) return recorded;
  let withdrawalsReapplied = 0;
  for (const w of recorded.value.withdrawals) {
    const again = await applyWithdrawals(deps, [
      { testBillId: w.testBillId, processedBy: w.processedBy, requestedBy: w.requestedBy },
    ]);
    if (!again.ok && again.error.code !== "NOT_FOUND") return again;
    const swept = await deletePrefixes(deps.files, [
      billPrefix(w.testBillId),
      quarantinePrefix(w.testBillId),
    ]);
    if (!swept.ok) return swept;
    withdrawalsReapplied += 1;
  }
  let deletionsReapplied = 0;
  const deletedBills = [
    ...new Set(
      recorded.value.events
        .filter(
          (e) =>
            e.kind === "identifier-found" ||
            e.kind === "quarantine-expired" ||
            e.kind === "lost-in-restore",
        )
        .flatMap((e) => (e.testBillId ? [e.testBillId] : [])),
    ),
  ];
  for (const id of deletedBills) {
    const gone = await deps.store.transaction("app", async (tx) =>
      ok(await deleteBillRows(tx, id, undefined, at)),
    );
    if (!gone.ok) return gone;
    if (gone.value) deletionsReapplied += 1;
  }

  // Step 3: withdrawals the access log holds after the backup time.
  const after = accessLogAfter(input.accessLogLines, Date.parse(input.backupAt));
  let withdrawalsFromAccessLog = 0;
  for (const w of after.withdrawals) {
    const staff = ids.StaffId.safeParse(w.staffId);
    if (!staff.success) continue;
    const answer = await applyWithdrawals(deps, [
      { testBillId: w.testBillId, processedBy: staff.data as StaffId, requestedBy: "staff" },
    ]);
    if (answer.ok) withdrawalsFromAccessLog += 1;
    else if (answer.error.code !== "NOT_FOUND") return answer;
  }

  // Steps 4 and 5 read the restored rows and the stored originals.
  const quarantined = await deps.files.list("quarantine/");
  if (!quarantined.ok) return quarantined;
  const rows = await deps.store.transaction("app", async (tx) => {
    const awaiting = await tx.billsInState("awaiting-redaction");
    const inSet = await tx.billsInState("in-set");
    const files = [];
    for (const b of awaiting) files.push(...(await tx.billFiles(b.testBillId)));
    return ok({ awaiting, inSet, files });
  });
  if (!rows.ok) return rows;
  const lost = lostInRestore(rows.value.awaiting, rows.value.files, new Set(quarantined.value));
  const toCheck = returnToCheck(rows.value.inSet, after.checked);
  const changed = await deps.store.transaction("app", async (tx) => {
    let lostCount = 0;
    for (const id of lost) if (await deleteBillRows(tx, id, "lost-in-restore", at)) lostCount += 1;
    for (const bill of toCheck) await tx.updateBill(bill);
    return ok(lostCount);
  });
  if (!changed.ok) return changed;

  // Step 6: objects with no row, and everything under exports/, with no grace period.
  let objectsDeleted = 0;
  for (const prefix of SWEPT_PREFIXES) {
    const listed = await deps.files.list(prefix);
    if (!listed.ok) return listed;
    if (listed.value.length === 0) continue;
    const named = idsNamed(listed.value);
    const facts = await deps.store.transaction("app", async (tx) =>
      ok(
        await tx.sweepFacts({
          testBillIds: named.testBillIds as TestBillId[],
          uploadIds: named.uploadIds as UploadId[],
          exportIds: named.exportIds as ExportId[],
        }),
      ),
    );
    if (!facts.ok) return facts;
    for (const key of listed.value) {
      if (!restoreOrphan(key, facts.value)) continue;
      const answer = await deps.files.delete(key);
      if (!answer.ok) return answer;
      objectsDeleted += 1;
    }
  }

  return ok({
    withdrawalsReapplied,
    deletionsReapplied,
    withdrawalsFromAccessLog,
    lostInRestore: changed.value,
    returnedToCheck: toCheck.length,
    objectsDeleted,
  });
}
