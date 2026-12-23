import "@/units/test-set-quality/boundary";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import type { ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import type { TestSetClock } from "@/units/test-set-quality/boundary";
import { SWEPT_PREFIXES } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { JobCounts, TEST_SET_JOB_NAMES } from "@/units/test-set-quality/jobs/jobRun";
import { LABEL_DRAFT_KEEP_MS } from "@/units/test-set-quality/model/drafts";
import type { DeletionEventRecord } from "@/units/test-set-quality/model/entities";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import {
  ARCHIVE_ROW_KEEP_MS,
  HANDOVER_WINDOW_MS,
  idsNamed,
  MAX_RENDER_ATTEMPTS,
  orphanDecision,
  quarantineExpired,
  UPLOAD_ROW_KEEP_MS,
} from "@/units/test-set-quality/model/sweep";
import { archiveKeysOf, fileKeysOf, uploadKeysOf } from "@/units/test-set-quality/model/withdrawal";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * `test-set-quarantine-sweep` (hourly, job role; BR2.6, BR11.6; security-design sections 6 and 7;
 * reliability-design section 4; code-generation Step 34). Each run, in order:
 *   1. deletes every beta original past its delete-by time with its bill and beta consent, and a
 *      DeletionEvent `quarantine-expired`;
 *   2. abandons uploads past their 24 hours (`upload-abandoned`);
 *   3. expires `ready` archives past their hour (`archive-expired`);
 *   4. runs the orphan sweep over `bills/`, `quarantine/`, `uploads/` and `exports/`: an object at
 *      least an hour old with no row is removed (pages a fault left behind in an upload completion,
 *      a sink crash after its temporary write, a picture drawn during a withdrawal);
 *   5. deletes BetaHandoverKey rows older than 10 minutes and closed rows past their keep time, and
 *      label drafts 30 days after their last save (internal-ui CN-IU3; BR4.3);
 *   6. writes the gauges `test_set_quarantine_past_due` and `test_set_render_gave_up`, and alerts
 *      when an original survived past its time (alert (b)).
 * Record changes come first, each in its own transaction with its keys queued, then the files are
 * deleted; a failed delete stays queued for the withdrawal retry. With `storeClosed` it does nothing.
 */

/** What the sweep needs. */
export interface SweepDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly clock: TestSetClock;
  readonly storeClosed?: boolean;
}

const iso = (ms: number) => new Date(ms).toISOString();

async function deleteKeys(
  deps: SweepDeps,
  counts: JobCounts,
  keys: readonly string[],
  kind: DeletionEventRecord["kind"] | "orphan",
): Promise<void> {
  let deleted = 0;
  for (const key of keys) {
    const answer = await deps.files.delete(key);
    if (answer.ok) deleted += 1;
    else counts.failed += 1;
  }
  if (deleted > 0) log("test-set.files-deleted", { testSetOutcome: kind, count: deleted });
}

const queued = (keys: readonly string[], at: string, testBillId?: TestBillId) =>
  keys.map((key) => ({ key, queuedAt: at, attempts: 0, ...(testBillId ? { testBillId } : {}) }));

const event = (kind: DeletionEventRecord["kind"], at: string, testBillId?: TestBillId) => ({
  eventId: newRecordId("deletionEvent"),
  kind,
  at,
  ...(testBillId ? { testBillId } : {}),
});

/** Step 1: expired beta originals, with their bill and consent (BR2.6). */
async function expireOriginals(deps: SweepDeps, counts: JobCounts, now: number): Promise<void> {
  const due = await deps.store.transaction("job", async (tx) =>
    ok(await tx.expiredOriginals(iso(now))),
  );
  if (!counts.store(due)) return;
  for (const original of due.value) {
    counts.examined += 1;
    const id = original.testBillId;
    const removed = await deps.store.transaction("job", async (tx) => {
      // Checked again inside the transaction: a redaction saved since the read keeps the bill.
      const bill = await tx.bill(id);
      const files = await tx.billFiles(id);
      const still = files.find((f) => f.kind === "quarantined-original");
      if (!bill || bill.state !== "awaiting-redaction" || !still || !quarantineExpired(still, now))
        return ok<string[]>([]);
      const keys = [
        ...fileKeysOf(files),
        ...(await tx.openUploads(id)).flatMap(uploadKeysOf),
      ].sort();
      await tx.queueDeletions(queued(keys, iso(now), id));
      await tx.deleteBill(id);
      if (bill.contributorConsentId) await tx.deleteConsent(bill.contributorConsentId);
      await tx.insertDeletionEvent(event("quarantine-expired", iso(now), id));
      return ok(keys);
    });
    if (!counts.store(removed)) continue;
    if (removed.value.length === 0) continue;
    counts.changed += 1;
    log("test-set.bill-deleted", { count: 1, testBillId: id });
    await deleteKeys(deps, counts, removed.value, "quarantine-expired");
  }
}

/** Step 2: uploads past their 24 hours (CN-TQ1). */
async function abandonUploads(deps: SweepDeps, counts: JobCounts, now: number): Promise<void> {
  const done = await deps.store.transaction("job", async (tx) => {
    const keys: string[] = [];
    const expired = await tx.uploadsExpiredBy(iso(now));
    for (const upload of expired) {
      const uploadKeys = uploadKeysOf(upload);
      await tx.closeUpload(upload.uploadId, "abandoned", iso(now));
      await tx.queueDeletions(queued(uploadKeys, iso(now), upload.testBillId));
      await tx.insertDeletionEvent(event("upload-abandoned", iso(now), upload.testBillId));
      keys.push(...uploadKeys);
    }
    return ok({ count: expired.length, keys });
  });
  if (!counts.store(done)) return;
  counts.examined += done.value.count;
  counts.changed += done.value.count;
  await deleteKeys(deps, counts, done.value.keys, "upload-abandoned");
}

/** Step 3: `ready` archives past their hour (security-design section 6). */
async function expireArchives(deps: SweepDeps, counts: JobCounts, now: number): Promise<void> {
  const done = await deps.store.transaction("job", async (tx) => {
    const keys: string[] = [];
    const expired = await tx.archivesExpiredBy(iso(now));
    for (const archive of expired) {
      const archiveKeys = archiveKeysOf(archive);
      await tx.closeArchive(archive.exportId, "expired", iso(now));
      await tx.queueDeletions(queued(archiveKeys, iso(now)));
      await tx.insertDeletionEvent(event("archive-expired", iso(now)));
      keys.push(...archiveKeys);
    }
    return ok({ count: expired.length, keys });
  });
  if (!counts.store(done)) return;
  counts.examined += done.value.count;
  counts.changed += done.value.count;
  await deleteKeys(deps, counts, done.value.keys, "archive-expired");
}

/** Step 4: objects with no row, at least an hour old (security-design section 7). */
async function sweepOrphans(deps: SweepDeps, counts: JobCounts, now: number): Promise<void> {
  for (const prefix of SWEPT_PREFIXES) {
    const listed = await deps.files.listObjects(prefix);
    if (!listed.ok) {
      counts.failed += 1;
      continue;
    }
    const objects = listed.value;
    counts.examined += objects.length;
    if (objects.length === 0) continue;
    const named = idsNamed(objects.map((o) => o.key));
    const facts = await deps.store.transaction("job", async (tx: TestSetTx) =>
      ok(
        await tx.sweepFacts({
          testBillIds: named.testBillIds as TestBillId[],
          uploadIds: named.uploadIds as UploadId[],
          exportIds: named.exportIds as ExportId[],
        }),
      ),
    );
    if (!counts.store(facts)) continue;
    const doomed = objects
      .filter(
        (o) =>
          orphanDecision(
            { key: o.key, lastModified: Date.parse(o.lastModified) },
            facts.value,
            now,
          ) === "delete",
      )
      .map((o) => o.key);
    const before = counts.failed;
    await deleteKeys(deps, counts, doomed, "orphan");
    counts.changed += doomed.length - (counts.failed - before);
  }
}

/** Step 5: old hand-over keys, closed rows past their keep time, and drafts 30 days after their last save (CN-IU3). */
async function deleteOldRows(deps: SweepDeps, counts: JobCounts, now: number): Promise<void> {
  const done = await deps.store.transaction("job", async (tx) =>
    ok(
      (await tx.deleteHandoverKeysBefore(iso(now - HANDOVER_WINDOW_MS))) +
        (await tx.deleteClosedUploadsBefore(iso(now - UPLOAD_ROW_KEEP_MS))) +
        (await tx.deleteClosedArchivesBefore(iso(now - ARCHIVE_ROW_KEEP_MS))) +
        (await tx.deleteLabelDraftsSavedBefore(iso(now - LABEL_DRAFT_KEEP_MS))),
    ),
  );
  if (counts.store(done)) counts.changed += done.value;
}

/** Step 6: the gauges, and the alert when an original outlived its time (alert (b)). */
async function gauges(deps: SweepDeps, counts: JobCounts, now: number): Promise<void> {
  const read = await deps.store.transaction("job", async (tx) =>
    ok({
      pastDue: await tx.quarantinePastDue(iso(now)),
      gaveUp: await tx.renderGaveUp(MAX_RENDER_ATTEMPTS),
    }),
  );
  if (!counts.store(read)) return;
  log("test-set.gauges", {
    quarantinePastDue: read.value.pastDue,
    renderGaveUp: read.value.gaveUp,
  });
  if (read.value.pastDue > 0) {
    raiseAlert("alert.test-set.quarantine-past-due", { count: read.value.pastDue });
  }
}

/** One run of the sweep. */
export async function runQuarantineSweep(deps: SweepDeps) {
  const counts = new JobCounts();
  if (deps.storeClosed) return counts.finish(TEST_SET_JOB_NAMES.quarantineSweep);
  const now = deps.clock.now();
  await expireOriginals(deps, counts, now);
  await abandonUploads(deps, counts, now);
  await expireArchives(deps, counts, now);
  await sweepOrphans(deps, counts, now);
  await deleteOldRows(deps, counts, now);
  await gauges(deps, counts, now);
  return counts.finish(TEST_SET_JOB_NAMES.quarantineSweep);
}

/** The sweep as a scheduled job: hourly. */
export function quarantineSweepJob(deps: SweepDeps): ScheduledJob {
  return {
    name: TEST_SET_JOB_NAMES.quarantineSweep,
    schedule: "every hour",
    intervalSeconds: 3600,
    run: () => runQuarantineSweep(deps),
  };
}
