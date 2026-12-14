// Step 47 (database job, Bolt 26): two promotions of one check at the same moment against real
// PostgreSQL (BR8.7, BR8.12; security-design section 8). The partial unique index
// `ts_promotion_one_pending` leaves exactly one pending record; the other start is refused
// LIBRARY_BUSY and writes nothing. Synthetic data only.
import { ok } from "@/contracts/server/errors/result";
import { syntheticRun } from "../../unit/test-set-quality/model/runFixtures";
import { promotionOf } from "../../unit/test-set-quality/store/storeContractBolt26";
import { pgStoreAllRoles, truncateAll } from "./bolt25Db";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

describeDb("promotion records at the same moment (real PostgreSQL)", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });
  beforeEach(async () => {
    await truncateAll(db);
  });

  it("leaves one pending record and answers the other LIBRARY_BUSY", async () => {
    const store = await pgStoreAllRoles(db);
    const run = syntheticRun();
    await store.transaction("app", async (tx) => {
      await tx.insertRun(run);
      return ok(undefined);
    });
    const a = promotionOf(run.accuracyRunId);
    const b = promotionOf(run.accuracyRunId);
    const insert = (record: typeof a) =>
      store.transaction("app", async (tx) => {
        await tx.insertPromotion(record);
        return ok(record.promotionId);
      });
    const answers = await Promise.all([insert(a), insert(b)]);
    const codes = answers.map((x) => (x.ok ? "ok" : x.error.code)).sort();
    expect(codes).toEqual(["LIBRARY_BUSY", "ok"]);
    const rows = await db
      .admin()
      .query("SELECT status FROM test_set.ts_promotion_record WHERE check_id = 'chk_cal-01'");
    expect(rows.rows).toEqual([{ status: "pending" }]);
    // Once the pending record is settled, a new one may start.
    const winner = answers.find((x) => x.ok);
    if (!winner?.ok) throw new Error("no winner");
    await store.transaction("app", async (tx) =>
      ok(await tx.settlePromotion(winner.value, "failed", "not-applied", run.importedAt)),
    );
    const again = await insert(promotionOf(run.accuracyRunId));
    expect(again.ok).toBe(true);
    await store.close();
  });

  it("lets two checks each hold a pending record at the same moment", async () => {
    const store = await pgStoreAllRoles(db);
    const run = syntheticRun();
    await store.transaction("app", async (tx) => {
      await tx.insertRun(run);
      return ok(undefined);
    });
    const one = promotionOf(run.accuracyRunId);
    const two = promotionOf(run.accuracyRunId, { checkId: "chk_cal-02" as typeof one.checkId });
    const answers = await Promise.all(
      [one, two].map((record) =>
        store.transaction("app", async (tx) => {
          await tx.insertPromotion(record);
          return ok(undefined);
        }),
      ),
    );
    expect(answers.every((x) => x.ok)).toBe(true);
    await store.close();
  });
});
