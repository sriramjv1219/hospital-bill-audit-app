// The shared store suite for the Bolt 26 operations (code-generation Step 47; security-design
// sections 6 and 8; infrastructure R-12 to R-14): runs imported once, one pending promotion per
// check settled once, one export in progress per account, the export claim with its stall and
// attempt limits, generation-checked build updates and the part record. Each call runs under the
// role that makes it in production, so against PostgreSQL the suite also proves the Bolt 26 grants
// are enough. Synthetic data only.
import type { AccuracyRunId, PromotionId, StaffId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";
import type { PromotionRecord } from "@/units/test-set-quality/model/runs";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";
import { syntheticRun } from "../model/runFixtures";
import { bill, type StoreUnderTest } from "./storeContract";
import { archiveOf } from "./storeContractBolt25";

const STAFF = "stf_CCCCCCCCCCCCCCCCCCCCCC" as StaffId;
const OTHER = "stf_DDDDDDDDDDDDDDDDDDDDDD" as StaffId;
const T0 = "2026-12-13T10:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const STALL = 30 * MIN;

let seq = 0;
const runIdOf = () => `arn_Bolt26Run${String((seq += 1)).padStart(13, "0")}` as AccuracyRunId;
const promotionIdOf = () => `prm_Bolt26Prm${String((seq += 1)).padStart(13, "0")}` as PromotionId;

export function promotionOf(
  accuracyRunId: AccuracyRunId,
  over: Partial<PromotionRecord> = {},
): PromotionRecord {
  return {
    promotionId: promotionIdOf(),
    checkId: "chk_cal-01" as PromotionRecord["checkId"],
    accuracyRunId,
    ruleLibraryVersion: "5.2026-12-01",
    realBillsInRun: 1,
    checkClass: "likely-error",
    target: 0.9,
    billsWithError: 10,
    billsWithout: 30,
    measuredPrecision: 0.9,
    status: "pending",
    promotedBy: STAFF,
    requestedAt: T0,
    ...over,
  };
}

/** Runs the Bolt 26 suite; `make` gives a fresh, empty store for each test. */
export function storeContractBolt26(make: () => Promise<StoreUnderTest>): void {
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
  const exporter = as("export");

  async function importRun(over: Parameters<typeof syntheticRun>[0] = {}) {
    const run = syntheticRun({ accuracyRunId: runIdOf(), runId: `run-${seq}`, ...over });
    const done = await app((tx) => tx.insertRun(run));
    expect(done.ok).toBe(true);
    return run;
  }

  describe("accuracy runs (BR7)", () => {
    it("imports a run once, reads it back exactly, and lists runs newest first", async () => {
      const older = await importRun({ ranAt: at(-HOUR), lineAccuracyPdf: 0.8999 });
      const newer = await importRun({ ranAt: T0 });
      expect((await app((tx) => tx.run(older.accuracyRunId))).value).toEqual(older);
      const again = await app((tx) => tx.insertRun({ ...newer, accuracyRunId: runIdOf() }));
      expect(again.error?.code).toBe("ALREADY_IMPORTED");
      const all = await app((tx) => tx.runs());
      expect(all.value?.map((r) => r.accuracyRunId)).toEqual([
        newer.accuracyRunId,
        older.accuracyRunId,
      ]);
      expect((await app((tx) => tx.run(runIdOf()))).value).toBeUndefined();
    });

    it("reads registered bills by ID and the withdrawn ones", async () => {
      const a = bill();
      const w = bill({ state: "withdrawn", withdrawnAt: T0 });
      await app(async (tx) => {
        await tx.insertBill(a);
        await tx.insertBill(w);
      });
      const found = await app((tx) =>
        tx.billsByIds([w.testBillId, a.testBillId, bill().testBillId]),
      );
      expect(found.value?.map((b) => b.testBillId).sort()).toEqual(
        [a.testBillId, w.testBillId].sort(),
      );
      expect((await app((tx) => tx.billsByIds([]))).value).toEqual([]);
      expect((await app((tx) => tx.withdrawnBillIds())).value).toEqual([w.testBillId]);
    });
  });

  describe("promotion records (BR8.7, BR8.12; security-design section 8)", () => {
    it("holds one pending record per check, answers a second LIBRARY_BUSY, and settles it once", async () => {
      const run = await importRun();
      const first = promotionOf(run.accuracyRunId);
      expect((await app((tx) => tx.insertPromotion(first))).ok).toBe(true);
      const second = await app((tx) => tx.insertPromotion(promotionOf(run.accuracyRunId)));
      expect(second.error?.code).toBe("LIBRARY_BUSY");
      const other = promotionOf(run.accuracyRunId, {
        checkId: "chk_cal-02" as PromotionRecord["checkId"],
        requestedAt: at(MIN),
      });
      expect((await app((tx) => tx.insertPromotion(other))).ok).toBe(true);
      expect((await app((tx) => tx.pendingPromotionOf("chk_cal-01"))).value).toEqual(first);
      expect((await job((tx) => tx.pendingPromotionsBefore(T0))).value).toEqual([first]);
      expect(
        (
          await job((tx) =>
            tx.settlePromotion(first.promotionId, "failed", "not-applied", at(2 * MIN)),
          )
        ).value,
      ).toBe(true);
      expect(
        (
          await app((tx) =>
            tx.settlePromotion(first.promotionId, "applied", undefined, at(3 * MIN)),
          )
        ).value,
      ).toBe(false);
      expect((await app((tx) => tx.promotion(first.promotionId))).value).toEqual({
        ...first,
        status: "failed",
        failedReason: "not-applied",
        settledAt: at(2 * MIN),
      });
      expect((await app((tx) => tx.pendingPromotionOf("chk_cal-01"))).value).toBeUndefined();
      // Settled, the check takes a new pending record.
      expect((await app((tx) => tx.insertPromotion(promotionOf(run.accuracyRunId)))).ok).toBe(true);
      expect(
        (await app((tx) => tx.settlePromotion(other.promotionId, "applied", "ignored", at(MIN))))
          .value,
      ).toBe(true);
      const list = await app((tx) => tx.promotions());
      expect(list.value).toHaveLength(3);
      expect(list.value?.find((p) => p.promotionId === other.promotionId)).toMatchObject({
        status: "applied",
      });
      expect(
        list.value?.find((p) => p.promotionId === other.promotionId)?.failedReason,
      ).toBeUndefined();
    });

    it("refuses a record whose run is not imported", async () => {
      const answer = await app((tx) => tx.insertPromotion(promotionOf(runIdOf())));
      expect(answer.error?.code).toBe("NOT_FOUND");
    });
  });

  describe("export start and claim (security-design section 6; R-08, R-12)", () => {
    async function withBills(n = 1) {
      // Synthetic stand-ins keep this suite store-only: the export rules here do not read sources.
      const made = Array.from({ length: n }, () => bill());
      await app(async (tx) => {
        for (const b of made) await tx.insertBill(b);
      });
      return made.map((b) => b.testBillId);
    }

    it("refuses a second export by the same account while one is building or ready and not expired", async () => {
      const ids = await withBills(2);
      const a = archiveOf({ createdBy: STAFF });
      expect((await app((tx) => tx.startArchive(a, ids, T0))).ok).toBe(true);
      expect((await app((tx) => tx.archiveBillIds(a.exportId))).value).toEqual([...ids].sort());
      const second = await app((tx) => tx.startArchive(archiveOf({ createdBy: STAFF }), ids, T0));
      expect(second.error?.code).toBe("ALREADY_IN_FORCE");
      // Another account may export at the same time.
      expect(
        (await app((tx) => tx.startArchive(archiveOf({ createdBy: OTHER }), ids, T0))).ok,
      ).toBe(true);
      // Once ready, it still counts until it expires.
      const claimed = await exporter((tx) => tx.claimArchive(T0, STALL, 3));
      const mine = claimed.value?.claimed;
      expect(mine?.exportId).toBe(a.exportId);
      await exporter((tx) =>
        tx.markArchiveReady(a.exportId, mine!.generation, {
          sizeBytes: 2048,
          partCount: 1,
          sha256: "e".repeat(64),
          builtAt: T0,
          expiresAt: at(HOUR),
        }),
      );
      const whileReady = await app((tx) =>
        tx.startArchive(archiveOf({ createdBy: STAFF }), ids, at(30 * MIN)),
      );
      expect(whileReady.error?.code).toBe("ALREADY_IN_FORCE");
      expect(
        (await app((tx) => tx.startArchive(archiveOf({ createdBy: STAFF }), ids, at(HOUR + 1)))).ok,
      ).toBe(true);
    });

    it("claims one archive at a time, oldest first, raising its generation and attempts", async () => {
      const ids = await withBills();
      const a = archiveOf({ createdBy: STAFF, createdAt: T0 });
      const b = archiveOf({ createdBy: OTHER, createdAt: at(MIN) });
      await app((tx) => tx.startArchive(a, ids, T0));
      await app((tx) => tx.startArchive(b, ids, T0));
      const first = await exporter((tx) => tx.claimArchive(at(2 * MIN), STALL, 3));
      expect(first.value?.claimed).toMatchObject({
        exportId: a.exportId,
        generation: 1,
        attempts: 1,
        claimedAt: at(2 * MIN),
        lastProgressAt: at(2 * MIN),
      });
      // While the first build makes progress, no second archive is claimed.
      expect(
        (await exporter((tx) => tx.claimArchive(at(3 * MIN), STALL, 3))).value?.claimed,
      ).toBeUndefined();
      expect((await exporter((tx) => tx.refreshArchive(a.exportId, 1, at(20 * MIN)))).value).toBe(
        true,
      );
      expect(
        (await exporter((tx) => tx.claimArchive(at(40 * MIN), STALL, 3))).value?.claimed,
      ).toBeUndefined();
      // No progress for 30 minutes: the stalled one is taken over with a new generation.
      const over = await exporter((tx) => tx.claimArchive(at(51 * MIN), STALL, 3));
      expect(over.value?.claimed).toMatchObject({
        exportId: a.exportId,
        generation: 2,
        attempts: 2,
      });
      expect((await exporter((tx) => tx.refreshArchive(a.exportId, 1, at(52 * MIN)))).value).toBe(
        false,
      );
    });

    it("moves a stalled archive with three claims to failed instead of claiming it again", async () => {
      const ids = await withBills();
      const a = archiveOf({ createdBy: STAFF });
      await app((tx) => tx.startArchive(a, ids, T0));
      for (let i = 0; i < 3; i += 1)
        expect(
          (await exporter((tx) => tx.claimArchive(at(i * 31 * MIN), STALL, 3))).value?.claimed
            ?.attempts,
        ).toBe(i + 1);
      const last = await exporter((tx) => tx.claimArchive(at(3 * 31 * MIN), STALL, 3));
      expect(last.value).toEqual({ failed: [a.exportId] });
      expect((await app((tx) => tx.archive(a.exportId))).value).toMatchObject({
        state: "failed",
        closedAt: at(3 * 31 * MIN),
      });
    });
  });

  describe("the build's final transaction and the parts (R-03, R-14)", () => {
    async function claimedArchive(partCount = 3) {
      const b = bill();
      await app((tx) => tx.insertBill(b));
      const a = archiveOf({ createdBy: STAFF });
      await app((tx) => tx.startArchive(a, [b.testBillId], T0));
      const claim = await exporter((tx) => tx.claimArchive(T0, STALL, 3));
      const generation = claim.value!.claimed!.generation;
      return { a, b, generation, partCount };
    }

    it("locks the archive and its bills, sets ready only at its generation, and records the export", async () => {
      const { a, b, generation } = await claimedArchive();
      const final = await exporter(async (tx) => {
        const locked = await tx.lockArchive(a.exportId);
        const bills = await tx.lockArchiveBills(a.exportId);
        const stale = await tx.markArchiveReady(a.exportId, generation + 1, {
          sizeBytes: 3 * 1024,
          partCount: 3,
          sha256: "f".repeat(64),
          builtAt: T0,
          expiresAt: at(HOUR),
        });
        const ready = await tx.markArchiveReady(a.exportId, generation, {
          sizeBytes: 3 * 1024,
          partCount: 3,
          sha256: "f".repeat(64),
          builtAt: T0,
          expiresAt: at(HOUR),
        });
        await tx.insertAccuracyExport({
          exportId: a.exportId,
          testBillIds: [b.testBillId],
          sha256: "f".repeat(64),
          exportedBy: STAFF,
          exportedAt: T0,
        });
        return { locked, bills, stale, ready };
      });
      expect(final.value?.locked?.state).toBe("building");
      expect(final.value?.bills).toEqual([
        { testBillId: b.testBillId, source: "synthetic", state: "in-set" },
      ]);
      expect(final.value?.stale).toBe(false);
      expect(final.value?.ready).toBe(true);
      expect((await app((tx) => tx.archive(a.exportId))).value).toMatchObject({
        state: "ready",
        readyGeneration: generation,
        partCount: 3,
      });
      expect((await app((tx) => tx.accuracyExports())).value).toEqual([
        expect.objectContaining({ exportId: a.exportId, testBillIds: [b.testBillId] }),
      ]);
      // A lost build cannot move a ready archive.
      expect(
        (await exporter((tx) => tx.markArchiveLost(a.exportId, generation, "withdrawn", T0))).value,
      ).toBe(false);
    });

    it("sets a lost build's archive withdrawn only at its own generation", async () => {
      const { a, generation } = await claimedArchive();
      expect(
        (await exporter((tx) => tx.markArchiveLost(a.exportId, generation + 1, "withdrawn", T0)))
          .value,
      ).toBe(false);
      expect(
        (await exporter((tx) => tx.markArchiveLost(a.exportId, generation, "withdrawn", at(MIN))))
          .value,
      ).toBe(true);
      expect((await app((tx) => tx.archive(a.exportId))).value).toMatchObject({
        state: "withdrawn",
        closedAt: at(MIN),
      });
    });

    it("records parts in any order, again and again, and reaches downloaded once", async () => {
      const { a, generation } = await claimedArchive();
      await exporter((tx) =>
        tx.markArchiveReady(a.exportId, generation, {
          sizeBytes: 3 * 1024,
          partCount: 3,
          sha256: "f".repeat(64),
          builtAt: T0,
          expiresAt: at(HOUR),
        }),
      );
      const part = (n: number, g = generation) =>
        app((tx) => tx.recordPart(a.exportId, g, n, at(MIN)));
      expect((await part(2, generation + 1)).value).toBeUndefined();
      expect((await part(2)).value).toMatchObject({ state: "ready", partsServed: "02" });
      expect((await part(2)).value).toMatchObject({ state: "ready", partsServed: "02" });
      expect((await part(1)).value).toMatchObject({ state: "ready", partsServed: "03" });
      expect((await part(3)).value).toMatchObject({
        state: "downloaded",
        partsServed: "07",
        closedAt: at(MIN),
      });
      expect((await part(3)).value).toBeUndefined();
    });
  });
}
