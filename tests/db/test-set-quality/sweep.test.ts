// Step 35: the hourly jobs against PostgreSQL and the S3-compatible file area (reliability-design
// sections 4, 7 and 11; security-design section 7): with the file area down for one run during each
// deletion kind the keys stay queued and the retry finishes them; a withdrawal during a render,
// during an upload completion, and a sink crash after its temporary write leave no file after the
// next sweep, and nothing younger than an hour is removed. Synthetic data only.
import type { TestBillId, UploadId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { billPageKey, quarantineTmpKey } from "@/units/test-set-quality/files/keys";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { RenderJob } from "@/units/test-set-quality/render/renderJob";
import { BETA_CONSENT, DAY, HOUR, ORIGINALS } from "../../unit/test-set-quality/bolt25";
import { fixture, OPS_A, redactedBill, uploadPage } from "../../unit/test-set-quality/scenario";
import { archiveOf } from "../../unit/test-set-quality/store/storeContractBolt25";
import { dbHarness, failingDeletes, truncateAll, type DbHarness } from "./bolt25Db";
import { describeS3, purge, storeAs } from "./s3Harness";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(180_000);

describeDb("the hourly jobs on PostgreSQL", () => {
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
      for (const prefix of ["bills/", "quarantine/", "uploads/", "exports/"]) await purge(prefix);
    });
    afterEach(async () => {
      await h?.pg.close();
    });

    const keys = async (prefix: string) => {
      const listed = await storeAs("job").list(prefix);
      if (!listed.ok) throw new Error(listed.error.code);
      return listed.value;
    };
    const sweep = (files: ObjectStore) =>
      runQuarantineSweep({ store: h.store, files, clock: h.clock });
    const retry = (files: ObjectStore) =>
      runWithdrawalRetry({ store: h.store, files, clock: h.clock });
    const accept = (file: Uint8Array) =>
      h.unit.acceptBetaOriginal({ file, documentType: "bill", betaConsentId: BETA_CONSENT });

    it("keeps each kind's keys queued with the file area down, and the retry finishes them", async () => {
      let failing = true;
      h = await dbHarness(db);
      const job = h.jobFiles;
      const flaky = failingDeletes(job, () => failing);
      // quarantine-expired
      const beta = await accept(ORIGINALS.png());
      expect(beta.ok).toBe(true);
      // upload-abandoned
      const id = await redactedBill(h as never);
      const upload = await h.unit.createUpload({
        staffId: OPS_A,
        testBillId: id,
        pageNumber: 9,
        format: "png",
        totalBytes: 3,
        chunkCount: 1,
      });
      if (!upload.ok) throw new Error(upload.error.code);
      const uploadId: UploadId = upload.value.uploadId;
      await h.unit.putChunk({
        staffId: OPS_A,
        testBillId: id,
        uploadId,
        n: 1,
        bytes: Uint8Array.of(1, 2, 3),
      });
      // archive-expired
      const archive = archiveOf({
        state: "ready",
        generation: 1,
        readyGeneration: 1,
        partCount: 1,
        sizeBytes: 1,
        sha256: "a".repeat(64),
        builtAt: new Date(h.clock.now()).toISOString(),
        expiresAt: new Date(h.clock.now() + HOUR).toISOString(),
      });
      await h.store.transaction(
        "app",
        async (tx) => (await tx.insertArchive(archive, []), ok(undefined)),
      );
      await storeAs("export").put(`exports/${archive.exportId}/1.tar`, Uint8Array.of(9));
      h.clock.advance(7 * DAY + HOUR);
      expect((await sweep(flaky)).ok).toBe(true);
      const queued = await h.store.transaction("job", async (tx) =>
        ok(await tx.pendingDeletions(100)),
      );
      expect(queued.ok && queued.value.map((p) => p.key.split("/")[0]).sort()).toEqual(
        expect.arrayContaining(["exports", "quarantine", "uploads"]),
      );
      expect((await keys("quarantine/")).length).toBeGreaterThan(0);
      failing = false;
      expect((await retry(job)).ok).toBe(true);
      expect(await keys("quarantine/")).toEqual([]);
      expect(await keys(`uploads/${uploadId}/`)).toEqual([]);
      expect(await keys("exports/")).toEqual([]);
      const left = await h.store.transaction("job", async (tx) =>
        ok(await tx.pendingDeletions(100)),
      );
      expect(left).toEqual({ ok: true, value: [] });
    });

    it("leaves no file after a withdrawal during a render", async () => {
      h = await dbHarness(db);
      h.renderer.next = () => ok({ outcome: "ok", pageCount: 3 });
      const beta = await accept(ORIGINALS.pdf());
      if (!beta.ok) throw new Error(beta.error.code);
      const id: TestBillId = beta.value.testBillId;
      h.renderer.next = (mode) =>
        ok(mode === "page" ? { outcome: "ok", png: ORIGINALS.png() } : { outcome: "ok" });
      const page = h.renderer.page.bind(h.renderer);
      h.renderer.page = async (file: Uint8Array, n: number) => {
        if (n === 2)
          expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
        return page(file, n);
      };
      const render = new RenderJob({ ...h.unit.deps, clock: h.clock, files: h.renderFiles });
      await render.runOnce();
      await render.idle();
      h.clock.advance(HOUR);
      await sweep(h.jobFiles);
      await retry(h.jobFiles);
      expect(await keys(`quarantine/${id}/`)).toEqual([]);
    });

    it("leaves no file after a withdrawal during an upload completion", async () => {
      const web = storeAs("web");
      let withdrawing: TestBillId | undefined;
      const files: ObjectStore = {
        ...failingDeletes(web, () => false),
        put: async (key, body, options) => {
          const stored = await web.put(key, body, options);
          if (withdrawing && key === billPageKey(withdrawing, 9, "png")) {
            const id = withdrawing;
            withdrawing = undefined;
            expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
          }
          return stored;
        },
      };
      h = await dbHarness(db, { files });
      const id = await redactedBill(h as never);
      withdrawing = id;
      const done = await uploadPage(h as never, id, 9, fixture("pages/page-01.png"), "png");
      expect(done.ok).toBe(false);
      await sweep(h.jobFiles);
      await retry(h.jobFiles);
      expect(await keys(`bills/${id}/`)).toEqual([]);
    });

    it("removes a sink's temporary object left by a crash only once it is an hour old", async () => {
      h = await dbHarness(db);
      const tmp = quarantineTmpKey("C".repeat(22));
      await storeAs("web").put(tmp, ORIGINALS.png());
      await sweep(h.jobFiles);
      expect(await keys("quarantine/tmp/")).toEqual([tmp]);
      h.clock.advance(HOUR + 60_000);
      await sweep(h.jobFiles);
      expect(await keys("quarantine/tmp/")).toEqual([]);
    });
  });
});
