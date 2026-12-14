// The shared store suite for the Bolt 25 operations (code-generation Step 31; NFR3.6, NFR3.10,
// R-03): withdrawal records, queued file deletions, the beta hand-over key with its 10-minute
// window, export archives and their stored selection, the hourly sweep queries and the render
// claim. Each call runs under the role that makes it in production, so against PostgreSQL the
// suite also proves the Bolt 25 grants are enough. Synthetic data only.
import type {
  ContributorConsentId,
  ExportId,
  StaffId,
  TestBillId,
  UploadId,
} from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";
import type {
  BillFileRecord,
  ConsentRecord,
  ExportArchiveRecord,
  TestBillRecord,
  WithdrawalRecord,
} from "@/units/test-set-quality/model/entities";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import { HANDOVER_WINDOW_MS } from "@/units/test-set-quality/model/sweep";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";
import { bill, consent, file, label, upload, type StoreUnderTest } from "./storeContract";

const STAFF = "stf_CCCCCCCCCCCCCCCCCCCCCC" as StaffId;
const T0 = "2026-12-13T10:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let seq = 0;
const exportId = () => `exp_${String((seq += 1)).padStart(22, "0")}` as ExportId;

/** A withdrawal record made at `when`. */
export function withdrawalOf(testBillId: TestBillId, when = T0): WithdrawalRecord {
  return {
    withdrawalId: newRecordId("withdrawal"),
    testBillId,
    requestedBy: "staff",
    processedBy: STAFF,
    withdrawnAt: when,
    contentDeletedAt: when,
    backupExpiresAt: new Date(Date.parse(when) + 30 * DAY).toISOString(),
  };
}

/** A beta consent and its bill, awaiting redaction. */
export function betaBill(): { consent: ConsentRecord; bill: TestBillRecord } {
  // A beta consent has no collector (BR3.3): it arrives through the sink, not from staff.
  const written = { ...consent() } as Partial<ConsentRecord>;
  delete written.collectedBy;
  const c = { ...written, consentKind: "beta" } as ConsentRecord;
  return {
    consent: c,
    bill: bill({
      source: "beta",
      state: "awaiting-redaction",
      contributorConsentId: c.contributorConsentId,
      registeredBy: undefined,
    }),
  };
}

/** A quarantined original of `pageCount` pages, kept until `deleteBy`. */
export function original(
  testBillId: TestBillId,
  options: { pageCount?: number; deleteBy?: string; format?: "pdf" | "png" } = {},
): BillFileRecord {
  const format = options.format ?? "pdf";
  return {
    testBillId,
    kind: "quarantined-original",
    pageNumber: 1,
    fileFormat: format,
    sha256: "c".repeat(64),
    sizeBytes: 200,
    storedAt: T0,
    deleteBy: options.deleteBy ?? at(7 * DAY),
    pageCount: options.pageCount ?? 1,
    pagesRendered: format === "pdf" ? 0 : 1,
    renderAttempts: 0,
  };
}

export function archiveOf(overrides: Partial<ExportArchiveRecord> = {}): ExportArchiveRecord {
  return {
    exportId: exportId(),
    state: "building",
    createdBy: STAFF,
    createdAt: T0,
    generation: 0,
    attempts: 0,
    partsServed: "",
    ...overrides,
  };
}

/** Runs the Bolt 25 suite; `make` gives a fresh, empty store for each test. */
export function storeContractBolt25(make: () => Promise<StoreUnderTest>): void {
  let sut: StoreUnderTest;
  let store: TestSetStore;
  beforeEach(async () => {
    sut = await make();
    store = sut.store;
  });
  afterEach(async () => {
    await sut.close();
  });

  type Answer<T> = { ok: boolean; value?: T; error?: { code: string } };
  const as =
    (role: TestSetRole) =>
    <T>(fn: (tx: TestSetTx) => Promise<T>): Promise<Answer<T>> =>
      store.transaction(role, async (tx) => ok(await fn(tx))) as Promise<Answer<T>>;
  const app = as("app");
  const job = as("job");
  const render = as("render");

  describe("withdrawal records (BR6)", () => {
    it("stores one withdrawal per bill, lists open ones oldest first and completes them", async () => {
      const a = bill();
      const b = bill();
      const wa = withdrawalOf(a.testBillId, at(HOUR));
      const wb = withdrawalOf(b.testBillId, T0);
      await app(async (tx) => {
        await tx.insertBill(a);
        await tx.insertBill(b);
        await tx.insertWithdrawal(wa);
        await tx.insertWithdrawal(wb);
      });
      expect((await app((tx) => tx.withdrawal(a.testBillId))).value).toEqual(wa);
      expect((await app((tx) => tx.withdrawal(bill().testBillId))).value).toBeUndefined();
      const again = await app((tx) => tx.insertWithdrawal(withdrawalOf(a.testBillId)));
      expect(again.error?.code).toBe("VALIDATION_FAILED");
      const open = await job((tx) => tx.openWithdrawals());
      expect(open.value?.map((w) => w.testBillId)).toEqual([b.testBillId, a.testBillId]);
      await job((tx) =>
        tx.completeWithdrawal(wb.withdrawalId, {
          cachesClearedAt: at(HOUR),
          completedAt: at(HOUR),
        }),
      );
      expect((await job((tx) => tx.openWithdrawals())).value?.map((w) => w.testBillId)).toEqual([
        a.testBillId,
      ]);
      const all = await job((tx) => tx.withdrawals());
      expect(all.value).toHaveLength(2);
      expect(all.value?.find((w) => w.testBillId === b.testBillId)?.completedAt).toBe(at(HOUR));
      const missing = await job((tx) =>
        tx.completeWithdrawal(newRecordId("withdrawal"), { completedAt: T0 }),
      );
      expect(missing.error?.code).toBe("NOT_FOUND");
    });

    it("deletes a bill's content and keeps its row (BR6.1)", async () => {
      const b = bill();
      await app(async (tx) => {
        await tx.insertBill(b);
        await tx.insertBillFile(file(b.testBillId));
        await tx.putLabel(label(b.testBillId, STAFF));
        await tx.insertAnswerKey({
          testBillId: b.testBillId,
          fingerprint: "d".repeat(64),
          generatorVersion: "1.0.0",
        });
      });
      await app((tx) => tx.deleteBillContent(b.testBillId));
      const left = await app(async (tx) => [
        (await tx.bill(b.testBillId))?.testBillId,
        (await tx.billFiles(b.testBillId)).length,
        (await tx.labels(b.testBillId)).length,
        await tx.answerKey(b.testBillId),
      ]);
      expect(left.value).toEqual([b.testBillId, 0, 0, undefined]);
    });

    it("finds a consent's bills, marks the consent withdrawn and lists bills by state", async () => {
      const c = consent();
      const one = bill({
        source: "consented",
        state: "awaiting-check",
        contributorConsentId: c.contributorConsentId,
      });
      const two = bill({
        source: "consented",
        state: "in-set",
        contributorConsentId: c.contributorConsentId,
      });
      await app(async (tx) => {
        await tx.insertConsent(c);
        await tx.insertBill(one);
        await tx.insertBill(two);
        await tx.insertBill(bill());
      });
      const backed = await app((tx) => tx.billsOfConsent(c.contributorConsentId));
      expect(backed.value?.map((b) => b.testBillId)).toEqual([one.testBillId, two.testBillId]);
      await app((tx) => tx.withdrawConsent(c.contributorConsentId, at(HOUR)));
      await app((tx) => tx.withdrawConsent(c.contributorConsentId, at(2 * HOUR)));
      expect((await app((tx) => tx.consent(c.contributorConsentId))).value?.withdrawnAt).toBe(
        at(HOUR),
      );
      const missing = await app((tx) =>
        tx.withdrawConsent("ccn_QQQQQQQQQQQQQQQQQQQQQQ" as ContributorConsentId, T0),
      );
      expect(missing.error?.code).toBe("NOT_FOUND");
      const checks = await app((tx) => tx.billsInState("awaiting-check"));
      expect(checks.value?.map((b) => b.testBillId)).toEqual([one.testBillId]);
    });

    it("deletes a bill's file rows of one kind only", async () => {
      const beta = betaBill();
      await app(async (tx) => {
        await tx.insertConsent(beta.consent);
        await tx.insertBill(beta.bill);
        await tx.insertBillFile(original(beta.bill.testBillId));
        await tx.insertBillFile(file(beta.bill.testBillId));
      });
      await app((tx) => tx.deleteBillFiles(beta.bill.testBillId, "quarantined-original"));
      const files = await app((tx) => tx.billFiles(beta.bill.testBillId));
      expect(files.value?.map((f) => f.kind)).toEqual(["redacted"]);
    });
  });

  describe("queued file deletions (NFR3.6)", () => {
    it("queues keys once, answers them oldest first, counts attempts and removes them", async () => {
      const b = bill();
      const w = withdrawalOf(b.testBillId);
      await app(async (tx) => {
        await tx.insertBill(b);
        await tx.insertWithdrawal(w);
        await tx.queueDeletions([
          { key: "bills/k2", withdrawalId: w.withdrawalId, queuedAt: at(MIN), attempts: 0 },
          { key: "bills/k1", withdrawalId: w.withdrawalId, queuedAt: T0, attempts: 0 },
          { key: "uploads/u1", testBillId: b.testBillId, queuedAt: at(2 * MIN), attempts: 0 },
        ]);
        await tx.queueDeletions([
          { key: "bills/k1", withdrawalId: w.withdrawalId, queuedAt: at(HOUR), attempts: 0 },
        ]);
      });
      const first = await job((tx) => tx.pendingDeletions(2));
      expect(first.value?.map((p) => [p.key, p.queuedAt])).toEqual([
        ["bills/k1", T0],
        ["bills/k2", at(MIN)],
      ]);
      await job((tx) => tx.raiseDeletionAttempts(["bills/k1", "bills/none"]));
      await job((tx) => tx.raiseDeletionAttempts([]));
      const mine = await job((tx) => tx.pendingOfWithdrawal(w.withdrawalId));
      expect(mine.value?.map((p) => [p.key, p.attempts]).sort()).toEqual([
        ["bills/k1", 1],
        ["bills/k2", 0],
      ]);
      await job((tx) => tx.removeDeletions(["bills/k1", "bills/k2"]));
      await job((tx) => tx.removeDeletions([]));
      expect((await job((tx) => tx.pendingOfWithdrawal(w.withdrawalId))).value).toEqual([]);
      expect((await job((tx) => tx.pendingDeletions(10))).value?.map((p) => p.key)).toEqual([
        "uploads/u1",
      ]);
    });
  });

  describe("the beta hand-over key (NFR3.10)", () => {
    const key = (acceptedAt: string, testBillId = bill().testBillId) => ({
      sha256: "e".repeat(64),
      testBillId,
      acceptedAt,
    });

    it("answers a retry inside 10 minutes and takes a new claim at 10 minutes", async () => {
      const first = key(T0);
      expect((await app((tx) => tx.claimHandoverKey(first, HANDOVER_WINDOW_MS))).value).toEqual({
        claimed: true,
      });
      const retry = await app((tx) =>
        tx.claimHandoverKey(key(at(HANDOVER_WINDOW_MS - 1000)), HANDOVER_WINDOW_MS),
      );
      expect(retry.value).toEqual({ claimed: false, earlier: first });
      const later = key(at(HANDOVER_WINDOW_MS));
      expect((await app((tx) => tx.claimHandoverKey(later, HANDOVER_WINDOW_MS))).value).toEqual({
        claimed: true,
      });
      const afterLater = await app((tx) =>
        tx.claimHandoverKey(key(at(HANDOVER_WINDOW_MS + MIN)), HANDOVER_WINDOW_MS),
      );
      expect(afterLater.value).toEqual({ claimed: false, earlier: later });
    });

    it("replaces a key whose bill is gone and deletes old keys", async () => {
      await app((tx) => tx.claimHandoverKey(key(T0), HANDOVER_WINDOW_MS));
      const replacement = key(at(MIN));
      await app((tx) => tx.replaceHandoverKey(replacement));
      const seen = await app((tx) => tx.claimHandoverKey(key(at(2 * MIN)), HANDOVER_WINDOW_MS));
      expect(seen.value).toEqual({ claimed: false, earlier: replacement });
      await app((tx) =>
        tx.claimHandoverKey({ ...key(at(5 * MIN)), sha256: "f".repeat(64) }, HANDOVER_WINDOW_MS),
      );
      expect((await job((tx) => tx.deleteHandoverKeysBefore(at(MIN)))).value).toBe(1);
      expect((await job((tx) => tx.deleteHandoverKeysBefore(at(MIN)))).value).toBe(0);
      expect((await job((tx) => tx.deleteHandoverKeysBefore(at(HOUR)))).value).toBe(1);
    });
  });

  describe("export archives (R-03)", () => {
    it("stores an archive with its selection and locks the archives naming a bill in ID order", async () => {
      const a = bill();
      const b = bill();
      const first = archiveOf();
      const second = archiveOf();
      await app(async (tx) => {
        await tx.insertBill(a);
        await tx.insertBill(b);
        await tx.insertArchive(second, [a.testBillId]);
        await tx.insertArchive(first, [a.testBillId, b.testBillId]);
      });
      expect((await app((tx) => tx.archive(first.exportId))).value).toEqual(first);
      expect((await app((tx) => tx.archive(exportId()))).value).toBeUndefined();
      const locked = await app((tx) => tx.lockArchivesOfBill(a.testBillId));
      expect(locked.value?.map((x) => x.exportId)).toEqual([first.exportId, second.exportId]);
      expect(
        (await app((tx) => tx.lockArchivesOfBill(b.testBillId))).value?.map((x) => x.exportId),
      ).toEqual([first.exportId]);
      const twice = await app((tx) => tx.insertArchive(first, []));
      expect(twice.error?.code).toBe("VALIDATION_FAILED");
      const noBill = await app((tx) => tx.insertArchive(archiveOf(), [bill().testBillId]));
      expect(noBill.error?.code).toBe("NOT_FOUND");
      await app((tx) => tx.closeArchive(first.exportId, "withdrawn", at(MIN)));
      expect((await app((tx) => tx.archive(first.exportId))).value).toEqual(
        expect.objectContaining({ state: "withdrawn", closedAt: at(MIN) }),
      );
      const gone = await app((tx) => tx.closeArchive(exportId(), "withdrawn", T0));
      expect(gone.error?.code).toBe("NOT_FOUND");
    });

    it("expires ready archives after their hour and deletes closed ones after 30 days", async () => {
      const ready = archiveOf({
        state: "ready",
        generation: 1,
        readyGeneration: 1,
        partCount: 1,
        sizeBytes: 10,
        sha256: "a".repeat(64),
        builtAt: T0,
        expiresAt: at(HOUR),
      });
      const open = archiveOf();
      await app(async (tx) => {
        await tx.insertArchive(ready, []);
        await tx.insertArchive(open, []);
      });
      expect((await job((tx) => tx.archivesExpiredBy(at(HOUR - 1000)))).value).toEqual([]);
      const due = await job((tx) => tx.archivesExpiredBy(at(HOUR)));
      expect(due.value?.map((x) => x.exportId)).toEqual([ready.exportId]);
      await job((tx) => tx.closeArchive(ready.exportId, "expired", at(HOUR)));
      expect((await job((tx) => tx.deleteClosedArchivesBefore(at(HOUR - 1000)))).value).toBe(0);
      expect((await job((tx) => tx.deleteClosedArchivesBefore(at(HOUR)))).value).toBe(1);
      expect((await job((tx) => tx.archive(ready.exportId))).value).toBeUndefined();
      expect((await job((tx) => tx.archive(open.exportId))).value?.state).toBe("building");
    });
  });

  describe("the hourly sweep (job role)", () => {
    it("finds originals past their delete-by time while the bill awaits redaction", async () => {
      const due = betaBill();
      const young = betaBill();
      await app(async (tx) => {
        for (const x of [due, young]) {
          await tx.insertConsent(x.consent);
          await tx.insertBill(x.bill);
        }
        await tx.insertBillFile(original(due.bill.testBillId, { deleteBy: at(HOUR) }));
        await tx.insertBillFile(original(young.bill.testBillId, { deleteBy: at(2 * HOUR) }));
      });
      const found = await job((tx) => tx.expiredOriginals(at(HOUR)));
      expect(found.value?.map((f) => f.testBillId)).toEqual([due.bill.testBillId]);
      expect((await job((tx) => tx.quarantinePastDue(at(HOUR)))).value).toBe(1);
      expect((await job((tx) => tx.quarantinePastDue(at(2 * HOUR)))).value).toBe(2);
      // The job role deletes the expired beta bill and its consent (BR2.6).
      const deleted = await job(async (tx) => {
        await tx.deleteBill(due.bill.testBillId);
        await tx.deleteConsent(due.consent.contributorConsentId);
      });
      expect(deleted.ok).toBe(true);
      expect((await job((tx) => tx.expiredOriginals(at(3 * HOUR)))).value).toHaveLength(1);
    });

    it("abandons expired uploads and deletes closed ones after their keep time", async () => {
      const b = bill();
      const u = upload(b.testBillId);
      const fresh = { ...upload(b.testBillId), expiresAt: at(3 * DAY) };
      await app(async (tx) => {
        await tx.insertBill(b);
        await tx.insertUpload(u);
        await tx.insertUpload(fresh);
      });
      const expired = await job((tx) => tx.uploadsExpiredBy(u.expiresAt));
      expect(expired.value?.map((x) => x.uploadId)).toEqual([u.uploadId]);
      await job((tx) => tx.closeUpload(u.uploadId, "abandoned", u.expiresAt));
      expect((await job((tx) => tx.uploadsExpiredBy(u.expiresAt))).value).toEqual([]);
      const gone = await job((tx) =>
        tx.closeUpload("upl_ZZZZZZZZZZZZZZZZZZZZZZ" as UploadId, "abandoned", T0),
      );
      expect(gone.error?.code).toBe("NOT_FOUND");
      expect((await job((tx) => tx.deleteClosedUploadsBefore(T0))).value).toBe(0);
      expect((await job((tx) => tx.deleteClosedUploadsBefore(u.expiresAt))).value).toBe(1);
      expect((await job((tx) => tx.upload(fresh.uploadId))).value?.state).toBe("open");
    });

    it("answers the facts the orphan sweep needs for the IDs a listing names", async () => {
      const b = bill();
      const u = upload(b.testBillId);
      const a = archiveOf({ generation: 2 });
      await app(async (tx) => {
        await tx.insertBill(b);
        await tx.insertBillFile(file(b.testBillId, 1));
        await tx.insertUpload(u);
        await tx.insertArchive(a, [b.testBillId]);
      });
      const unknownBill = bill().testBillId;
      const facts = await job((tx) =>
        tx.sweepFacts({
          testBillIds: [b.testBillId, unknownBill],
          uploadIds: [u.uploadId, "upl_ZZZZZZZZZZZZZZZZZZZZZZ" as UploadId],
          exportIds: [a.exportId, exportId()],
        }),
      );
      expect([...(facts.value?.bills ?? new Map())]).toEqual([[b.testBillId, "in-set"]]);
      expect(facts.value?.files).toEqual([
        { testBillId: b.testBillId, kind: "redacted", pageNumber: 1, fileFormat: "png" },
      ]);
      expect([...(facts.value?.uploads ?? new Map())]).toEqual([[u.uploadId, "open"]]);
      expect(facts.value?.archives.get(a.exportId)).toEqual(
        expect.objectContaining({ state: "building", generation: 2 }),
      );
      expect(facts.value?.archives.size).toBe(1);
      const empty = await job((tx) =>
        tx.sweepFacts({ testBillIds: [], uploadIds: [], exportIds: [] }),
      );
      expect(empty.value?.bills.size).toBe(0);
      expect(empty.value?.files).toEqual([]);
    });
  });

  describe("the render claim (render role)", () => {
    async function seedOriginal(pageCount: number, format: "pdf" | "png" = "pdf") {
      const beta = betaBill();
      await app(async (tx) => {
        await tx.insertConsent(beta.consent);
        await tx.insertBill(beta.bill);
        await tx.insertBillFile(original(beta.bill.testBillId, { pageCount, format }));
      });
      return beta.bill.testBillId;
    }

    it("claims a PDF original once per 10 minutes, at most 3 times, then counts it given up", async () => {
      const id = await seedOriginal(3);
      await seedOriginal(1, "png");
      const first = await render((tx) => tx.claimRender(T0, 10 * MIN, 3));
      expect(first.value).toEqual({
        testBillId: id,
        fileFormat: "pdf",
        pageCount: 3,
        pagesRendered: 0,
        renderAttempts: 1,
        renderClaimedAt: T0,
      });
      expect((await render((tx) => tx.claimRender(at(9 * MIN), 10 * MIN, 3))).value).toBe(
        undefined,
      );
      expect(
        (await render((tx) => tx.claimRender(at(10 * MIN), 10 * MIN, 3))).value?.renderAttempts,
      ).toBe(2);
      expect(
        (await render((tx) => tx.claimRender(at(20 * MIN), 10 * MIN, 3))).value?.renderAttempts,
      ).toBe(3);
      expect((await render((tx) => tx.claimRender(at(30 * MIN), 10 * MIN, 3))).value).toBe(
        undefined,
      );
      expect((await job((tx) => tx.renderGaveUp(3))).value).toBe(1);
    });

    it("records pages drawn, never beyond the page count, and stops claiming a finished original", async () => {
      const id = await seedOriginal(2);
      await render((tx) => tx.claimRender(T0, 10 * MIN, 3));
      expect((await render((tx) => tx.recordRendered(id, 1, at(MIN)))).value).toBe(true);
      expect((await render((tx) => tx.renderClaimOf(id))).value).toEqual(
        expect.objectContaining({ pagesRendered: 1, renderClaimedAt: at(MIN) }),
      );
      await render((tx) => tx.recordRendered(id, 0, at(2 * MIN)));
      expect((await render((tx) => tx.renderClaimOf(id))).value?.pagesRendered).toBe(1);
      await render((tx) => tx.recordRendered(id, 5, at(3 * MIN)));
      expect((await render((tx) => tx.renderClaimOf(id))).value?.pagesRendered).toBe(2);
      expect((await render((tx) => tx.claimRender(at(HOUR), 10 * MIN, 3))).value).toBeUndefined();
      expect((await job((tx) => tx.renderGaveUp(1))).value).toBe(0);
      const gone = bill().testBillId;
      expect((await render((tx) => tx.recordRendered(gone, 1, T0))).value).toBe(false);
      expect((await render((tx) => tx.renderClaimOf(gone))).value).toBeUndefined();
    });
  });
}
