// Step 31: the beta sink's retry key against PostgreSQL and the S3-compatible file area
// (reliability-design sections 6 and 11; NFR3.10): two identical hand-overs at once leave one bill,
// and identical bytes 11 minutes later make a second. Synthetic originals only.
import { ok } from "@/contracts/server/errors/result";
import { BETA_CONSENT, MINUTE, ORIGINALS } from "../../unit/test-set-quality/bolt25";
import { dbHarness, truncateAll, type DbHarness } from "./bolt25Db";
import { describeS3, purge } from "./s3Harness";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

describeDb("the beta sink on PostgreSQL", () => {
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
      await purge("quarantine/");
      h = await dbHarness(db);
    });
    afterEach(async () => {
      await h.pg.close();
    });

    const accept = () =>
      h.unit.acceptBetaOriginal({
        file: ORIGINALS.png(),
        documentType: "bill",
        betaConsentId: BETA_CONSENT,
      });
    const bills = async () =>
      (await h.store.transaction("app", async (tx) => ok(await tx.listBills(undefined, 50)))) as {
        ok: true;
        value: { testBillId: string }[];
      };

    it("leaves one bill for two identical hand-overs at once, and both answer it", async () => {
      const [a, b] = await Promise.all([accept(), accept()]);
      expect(a.ok && b.ok).toBe(true);
      if (!a.ok || !b.ok) return;
      expect(b.value).toEqual(a.value);
      expect((await bills()).value.map((x) => x.testBillId)).toEqual([a.value.testBillId]);
      const listed = await h.jobFiles.list("quarantine/");
      expect(listed.ok && listed.value).toEqual([`quarantine/${a.value.testBillId}/original.png`]);
    });

    it("makes a second bill from identical bytes 11 minutes later", async () => {
      const first = await accept();
      h.clock.advance(11 * MINUTE);
      const second = await accept();
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(second.value.testBillId).not.toBe(first.value.testBillId);
      expect((await bills()).value).toHaveLength(2);
    });
  });
});
