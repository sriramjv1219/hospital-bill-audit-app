// Step 35: the restore steps 2 to 6 against a synthetic PostgreSQL store and the S3-compatible file
// area (reliability-design section 8), run with the job file credential: a withdrawal, an
// identifier check and a beta hand-over after the backup time. Synthetic data only.
import type { TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { restoreTestSet } from "@/units/test-set-quality/restore/restore";
import { BETA_CONSENT, HOUR, ORIGINALS } from "../../unit/test-set-quality/bolt25";
import { inSetBill, OPS_A, OPS_B } from "../../unit/test-set-quality/scenario";
import { dbHarness, truncateAll, type DbHarness } from "./bolt25Db";
import { describeS3, purge, storeAs } from "./s3Harness";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(180_000);

describeDb("the restore on PostgreSQL", () => {
  describeS3("with the S3-compatible file area", () => {
    let db: TsTestDatabase;
    let h: DbHarness;
    beforeAll(async () => {
      db = await createTsTestDatabase();
      await truncateAll(db);
      for (const prefix of ["bills/", "quarantine/", "uploads/", "exports/"]) await purge(prefix);
    });
    afterAll(async () => {
      await h?.pg.close();
      await db.drop();
    });

    it("applies the access log after the backup and deletes what a lost original and no row leave", async () => {
      h = await dbHarness(db);
      const backupAt = new Date(h.clock.now()).toISOString();
      const withdrawnLater = await inSetBill(h as never);
      const checkedLater = await inSetBill(h as never, 1);
      const beta = await h.unit.acceptBetaOriginal({
        file: ORIGINALS.png(),
        documentType: "bill",
        betaConsentId: BETA_CONSENT,
      });
      if (!beta.ok) throw new Error(beta.error.code);
      // The file area was not restored with the database: the beta original is gone.
      await storeAs("job").delete(`quarantine/${beta.value.testBillId}/original.png`);
      await storeAs("export").put(
        `exports/exp_${"RESTORE".padEnd(22, "A")}/1.tar`,
        Uint8Array.of(1),
      );
      h.clock.advance(HOUR);
      const later = new Date(h.clock.now()).toISOString();
      const report = await restoreTestSet(
        { store: h.store, files: h.jobFiles, clock: h.clock },
        {
          backupAt,
          accessLogLines: [
            {
              event: "accesslog.entry",
              staffId: OPS_A,
              entryAt: later,
              accessAction: "write",
              accessTargetType: "withdrawal",
              accessTargetId: withdrawnLater,
              accessOutcome: "allowed",
            },
            {
              event: "accesslog.entry",
              staffId: OPS_B,
              entryAt: later,
              accessAction: "write",
              accessTargetType: "test-bill",
              accessTargetId: checkedLater,
              accessOutcome: "allowed",
            },
          ],
        },
      );
      expect(report.ok && report.value).toEqual(
        expect.objectContaining({
          withdrawalsFromAccessLog: 1,
          lostInRestore: 1,
          returnedToCheck: 1,
        }),
      );
      const stateOf = async (id: TestBillId) => {
        const read = await h.store.transaction("app", async (tx) => ok(await tx.bill(id)));
        return read.ok ? read.value?.state : "error";
      };
      expect(await stateOf(withdrawnLater)).toBe("withdrawn");
      expect(await stateOf(checkedLater)).toBe("awaiting-check");
      expect(await stateOf(beta.value.testBillId)).toBeUndefined();
      const exportsLeft = await storeAs("job").list("exports/");
      expect(exportsLeft).toEqual({ ok: true, value: [] });
      const billsLeft = await storeAs("job").list(`bills/${withdrawnLater}/`);
      expect(billsLeft).toEqual({ ok: true, value: [] });
    });
  });
});
