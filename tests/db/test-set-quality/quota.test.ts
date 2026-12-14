// Step 35: the 95% quota refusal against PostgreSQL and the S3-compatible file area (infrastructure
// "File-area sizing"; NFR14.6): the sink refuses STORE_UNAVAILABLE and stores no object and no row.
import { ok } from "@/contracts/server/errors/result";
import { BETA_CONSENT, ORIGINALS } from "../../unit/test-set-quality/bolt25";
import { dbHarness, truncateAll, type DbHarness } from "./bolt25Db";
import { describeS3, purge, storeAs } from "./s3Harness";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

describeDb("the 95% quota refusal on PostgreSQL", () => {
  describeS3("with the S3-compatible file area", () => {
    let db: TsTestDatabase;
    let h: DbHarness;
    beforeAll(async () => {
      db = await createTsTestDatabase();
      await truncateAll(db);
      await purge("quarantine/");
    });
    afterAll(async () => {
      await h?.pg.close();
      await db.drop();
    });

    it("refuses a beta original at 96% of the working quota and stores nothing", async () => {
      h = await dbHarness(db, { quotas: { working: 100 } });
      const answer = await h.unit.acceptBetaOriginal({
        file: ORIGINALS.png(),
        documentType: "bill",
        betaConsentId: BETA_CONSENT,
      });
      expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
      const listed = await storeAs("job").list("quarantine/");
      expect(listed).toEqual({ ok: true, value: [] });
      const bills = await h.store.transaction("app", async (tx) =>
        ok(await tx.listBills(undefined, 10)),
      );
      expect(bills).toEqual({ ok: true, value: [] });
    });
  });
});
