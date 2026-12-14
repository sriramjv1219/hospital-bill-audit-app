// Steps 31 and 35: withdrawal against PostgreSQL and the S3-compatible file area (R-03; NFR3.6;
// reliability-design section 7): the archive locks are taken first and wait for a build holding
// one, the records and the queued keys are one transaction that a crash leaves untouched, and with
// the file area down the hourly retry finishes the deletes. Synthetic bills only.
import type { ExportId, TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { billPageKey } from "@/units/test-set-quality/files/keys";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { createTestSetQuality } from "@/units/test-set-quality";
import type { TestSetStore } from "@/units/test-set-quality/store/store";
import { OPS_A } from "../../unit/test-set-quality/scenario";
import { bill, file } from "../../unit/test-set-quality/store/storeContract";
import { archiveOf } from "../../unit/test-set-quality/store/storeContractBolt25";
import { dbHarness, failingDeletes, truncateAll, type DbHarness } from "./bolt25Db";
import { describeS3, purge, storeAs } from "./s3Harness";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

describeDb("withdrawal on PostgreSQL", () => {
  describeS3("with the S3-compatible file area", () => {
    let db: TsTestDatabase;
    let h: DbHarness;
    beforeAll(async () => {
      db = await createTsTestDatabase();
    });
    afterAll(async () => {
      await db.drop();
    });
    beforeEach(async () => {
      await truncateAll(db);
      await purge("bills/");
      await purge("exports/");
    });
    afterEach(async () => {
      await h?.pg.close();
    });

    /** An in-set synthetic bill with one stored page, named by two building archives. */
    async function seeded(store: TestSetStore, files: ObjectStore) {
      const b = bill();
      const archives = [archiveOf({ generation: 1 }), archiveOf({ generation: 1 })];
      await store.transaction("app", async (tx) => {
        await tx.insertBill(b);
        await tx.insertBillFile(file(b.testBillId, 1));
        for (const a of archives) await tx.insertArchive(a, [b.testBillId]);
        return ok(undefined);
      });
      await files.put(billPageKey(b.testBillId, 1, "png"), Uint8Array.of(1, 2, 3));
      return { id: b.testBillId as TestBillId, archives: archives.map((a) => a.exportId) };
    }

    const stateOf = async (id: TestBillId) =>
      (
        (await h.store.transaction("app", async (tx) => ok(await tx.bill(id)))) as {
          value?: { state: string };
        }
      ).value?.state;

    it("waits for a build holding an archive lock, then withdraws the archives in exportId order", async () => {
      h = await dbHarness(db);
      const { id, archives } = await seeded(h.store, h.files);
      const holder = await db.as("hbc_ts_export");
      const client = await holder.connect();
      await client.query("BEGIN");
      await client.query(
        "SELECT export_id FROM test_set.ts_export_archive WHERE export_id = $1 FOR UPDATE",
        [[...archives].sort()[1]],
      );
      let finished = false;
      const withdrawal = h.unit.withdraw({ staffId: OPS_A, testBillId: id }).then((answer) => {
        finished = true;
        return answer;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(finished).toBe(false);
      await client.query("COMMIT");
      client.release();
      expect((await withdrawal).ok).toBe(true);
      for (const exportId of archives) {
        const a = await h.store.transaction("app", async (tx) =>
          ok(await tx.archive(exportId as ExportId)),
        );
        expect(a.ok && a.value?.state).toBe("withdrawn");
      }
      expect(await stateOf(id)).toBe("withdrawn");
    });

    it("leaves everything as it was when the process dies inside the records transaction", async () => {
      h = await dbHarness(db);
      const { id, archives } = await seeded(h.store, h.files);
      const real = h.pg;
      const crashing: TestSetStore = {
        transaction: (role, fn) =>
          real.transaction(role, (tx) =>
            fn({
              ...tx,
              insertWithdrawal: async (w) => {
                await tx.insertWithdrawal(w);
                throw new Error("the process died");
              },
            }),
          ),
        ping: () => real.ping(),
        close: () => real.close(),
      } as TestSetStore;
      const unit = createTestSetQuality({ ...h.unit.deps, store: crashing });
      const answer = await unit.withdraw({ staffId: OPS_A, testBillId: id });
      expect(answer.ok).toBe(false);
      expect(await stateOf(id)).toBe("in-set");
      const left = await h.store.transaction("job", async (tx) =>
        ok({
          withdrawal: await tx.withdrawal(id),
          pending: await tx.pendingDeletions(10),
          archive: await tx.archive(archives[0] as ExportId),
          files: (await tx.billFiles(id)).length,
        }),
      );
      expect(left.ok && left.value).toEqual({
        withdrawal: undefined,
        pending: [],
        archive: expect.objectContaining({ state: "building" }),
        files: 1,
      });
    });

    it("queues the keys with the file area down, and the retry finishes and completes the withdrawal", async () => {
      let failing = true;
      const web = storeAs("web");
      h = await dbHarness(db, { files: failingDeletes(web, () => failing) });
      const { id } = await seeded(h.store, web);
      expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
      expect((await web.exists(billPageKey(id, 1, "png"))).ok).toBe(true);
      const deps = { store: h.store, clock: h.clock };
      expect(
        (await runWithdrawalRetry({ ...deps, files: failingDeletes(h.jobFiles, () => failing) }))
          .ok,
      ).toBe(true);
      const pending = await h.store.transaction("job", async (tx) =>
        ok(await tx.pendingDeletions(50)),
      );
      expect(pending.ok && pending.value.every((p) => p.attempts === 1)).toBe(true);
      failing = false;
      expect((await runWithdrawalRetry({ ...deps, files: h.jobFiles })).ok).toBe(true);
      const exists = await web.exists(billPageKey(id, 1, "png"));
      expect(exists.ok && exists.value).toBe(false);
      const record = await h.store.transaction("job", async (tx) => ok(await tx.withdrawal(id)));
      expect(record.ok && record.value?.completedAt).toBeDefined();
    });
  });
});
