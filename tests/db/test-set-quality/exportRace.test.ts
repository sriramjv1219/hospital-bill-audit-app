// Step 51 (database job, Bolt 26): the export build race (security-design section 6; R-03) against
// real PostgreSQL and the S3-compatible file area, with a withdrawal injected before the claim,
// during the stream, between the archive lock and the bill check, between the check and the update,
// and as a withdrawal paused after its bill change while a new archive is created (committing after
// 2 s, after 7 s, and held past the export role's 10 s lock limit). Every case ends with no
// downloadable archive and no file after the next sweep; none deadlocks. Synthetic data only.
import type { ExportId, TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { BuilderHooks } from "@/units/test-set-quality/export/builder";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import { reconciledBill, SESSION_A } from "../../unit/test-set-quality/bolt26";
import type { Harness } from "../../unit/test-set-quality/harness";
import { OPS_A } from "../../unit/test-set-quality/scenario";
import { dbHarness, truncateAll, type DbHarness } from "./bolt25Db";
import { storeAs } from "./s3Harness";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(180_000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDb("the export build race (real PostgreSQL and file area)", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });
  const open: DbHarness[] = [];
  beforeEach(async () => {
    await truncateAll(db);
  });
  afterEach(async () => {
    // Each harness holds a pool per role; closing them keeps the server under its connection limit.
    await Promise.all(open.splice(0).map((h) => h.pg.close()));
  });

  /** The unit over both containers, the export credential for builds, and swappable seams. */
  async function harness() {
    const seams: { current: BuilderHooks } = { current: {} };
    const hooks: BuilderHooks = {
      beforeStream: () => seams.current.beforeStream?.() ?? Promise.resolve(),
      duringStream: () => seams.current.duringStream?.() ?? Promise.resolve(),
      afterArchiveLock: () => seams.current.afterArchiveLock?.() ?? Promise.resolve(),
      afterBillCheck: () => seams.current.afterBillCheck?.() ?? Promise.resolve(),
      beforeCommit: () => seams.current.beforeCommit?.() ?? Promise.resolve(),
    };
    const h = await dbHarness(db, {
      overrides: { exportFiles: storeAs("export"), exportHooks: hooks },
    });
    open.push(h);
    h.access.steppedUp.add(SESSION_A);
    const bill = await reconciledBill(h as unknown as Harness);
    return { h, bill, seams };
  }

  const start = async (h: DbHarness, bill: TestBillId): Promise<ExportId> => {
    const s = await h.unit.startExport({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      testBillIds: [bill],
    });
    if (!s.ok) throw new Error(`start: ${s.error.code}`);
    return s.value.exportId;
  };
  const build = async (h: DbHarness) => {
    await h.unit.exportJob.runOnce();
    await h.unit.exportJob.idle();
  };
  const row = async (id: ExportId) =>
    (
      await db
        .admin()
        .query(
          "SELECT state, generation, attempts FROM test_set.ts_export_archive WHERE export_id = $1",
          [id],
        )
    ).rows[0] as { state: string; generation: number; attempts: number };
  const accuracyExports = async (id: ExportId) =>
    Number(
      (
        await db
          .admin()
          .query("SELECT count(*) AS n FROM test_set.ts_accuracy_export WHERE export_id = $1", [id])
      ).rows[0].n,
    );
  const exportKeys = async (h: DbHarness, id: ExportId) => {
    const listed = await h.jobFiles.list(`exports/${id}/`);
    if (!listed.ok) throw new Error(listed.error.code);
    return listed.value;
  };
  /** The next sweep: the withdrawal retry and the hourly sweep, under the job credential. */
  const sweep = async (h: DbHarness) => {
    await runWithdrawalRetry({ store: h.pg, files: h.jobFiles, clock: h.clock });
    await runQuarantineSweep({ store: h.pg, files: h.jobFiles, clock: h.clock });
  };
  /** Nothing downloadable: part 1 is NOT_FOUND. */
  const notDownloadable = async (h: DbHarness, id: ExportId) => {
    const part = await h.unit.readExportPart({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      exportId: id,
      part: 1,
    });
    expect(part.ok ? "ok" : part.error.code).toBe("NOT_FOUND");
  };
  const withdraw = (h: DbHarness, bill: TestBillId) =>
    h.unit.withdraw({ staffId: OPS_A, testBillId: bill });

  it("a withdrawal before the claim: the archive is withdrawn and nothing is built", async () => {
    const { h, bill } = await harness();
    const id = await start(h, bill);
    expect((await withdraw(h, bill)).ok).toBe(true);
    await build(h);
    expect((await row(id)).state).toBe("withdrawn");
    expect(await accuracyExports(id)).toBe(0);
    await sweep(h);
    expect(await exportKeys(h, id)).toEqual([]);
    await notDownloadable(h, id);
  });

  it("a withdrawal during the stream: the build loses and deletes its own key", async () => {
    const { h, bill, seams } = await harness();
    const id = await start(h, bill);
    seams.current = {
      duringStream: async () => {
        seams.current = {};
        expect((await withdraw(h, bill)).ok).toBe(true);
      },
    };
    await build(h);
    expect(h.unit.exportJob.outcomes).toEqual(["lost"]);
    expect((await row(id)).state).toBe("withdrawn");
    expect(await accuracyExports(id)).toBe(0);
    await sweep(h);
    expect(await exportKeys(h, id)).toEqual([]);
    await notDownloadable(h, id);
  });

  it.each([
    ["between the archive lock and the bill check", "afterArchiveLock"],
    ["between the bill check and the update", "afterBillCheck"],
  ] as const)(
    "a withdrawal %s waits for the build's lock, then closes the ready archive",
    async (_label, seam) => {
      const { h, bill, seams } = await harness();
      const id = await start(h, bill);
      let withdrawal: Promise<unknown> | undefined;
      seams.current = {
        [seam]: async () => {
          seams.current = {};
          withdrawal = withdraw(h, bill);
          await sleep(500); // the withdrawal is now waiting on the archive row lock
        },
      };
      await build(h);
      expect(h.unit.exportJob.outcomes).toEqual(["ready"]);
      expect(await withdrawal).toMatchObject({ ok: true });
      // The build locked first: it reached ready, then the withdrawal closed it (R-03).
      expect((await row(id)).state).toBe("withdrawn");
      await sweep(h);
      expect(await exportKeys(h, id)).toEqual([]);
      await notDownloadable(h, id);
    },
  );

  /** A withdrawal's bill change, held uncommitted on its own connection (R-03). */
  async function pausedWithdrawal(bill: TestBillId) {
    const client = await db.admin().connect();
    await client.query("BEGIN");
    await client.query(
      "UPDATE test_set.ts_test_bill SET state = 'withdrawn', withdrawn_at = now() WHERE test_bill_id = $1",
      [bill],
    );
    return {
      commit: async () => {
        await client.query("COMMIT");
        client.release();
      },
    };
  }

  it.each([2_000, 7_000])(
    "a withdrawal paused after its bill change while a new archive is created, committing after %i ms",
    async (holdMs) => {
      const { h, bill } = await harness();
      const paused = await pausedWithdrawal(bill);
      const id = await start(h, bill); // the uncommitted change is not visible to the start
      const committing = sleep(holdMs).then(() => paused.commit());
      await build(h); // the final bill check waits for the commit
      await committing;
      expect(h.unit.exportJob.outcomes).toEqual(["withdrawn"]);
      expect((await row(id)).state).toBe("withdrawn");
      expect(await accuracyExports(id)).toBe(0);
      const events = await db
        .admin()
        .query(
          "SELECT count(*) AS n FROM test_set.ts_deletion_event WHERE kind = 'archive-withdrawn'",
        );
      expect(Number(events.rows[0].n)).toBe(1);
      expect(await exportKeys(h, id)).toEqual([]);
      await notDownloadable(h, id);
    },
  );

  it("a withdrawal held past 10 s fails the build with the lock limit; the archive stays building", async () => {
    const { h, bill } = await harness();
    const paused = await pausedWithdrawal(bill);
    const id = await start(h, bill);
    await build(h);
    await paused.commit();
    expect(h.unit.exportJob.outcomes).toEqual(["failed"]);
    expect(await row(id)).toMatchObject({ state: "building", generation: 1, attempts: 1 });
    expect(await accuracyExports(id)).toBe(0);
    expect(await exportKeys(h, id)).toEqual([]);
    await notDownloadable(h, id);
    // A taken-over build that wakes up changes nothing: the next claim finds the bill withdrawn.
    h.clock.advance(31 * 60_000);
    await build(h);
    expect(h.unit.exportJob.outcomes).toEqual(["failed", "withdrawn"]);
    expect((await row(id)).state).toBe("withdrawn");
  });

  it("a taken-over build that wakes up changes nothing", async () => {
    const { h, bill, seams } = await harness();
    const id = await start(h, bill);
    seams.current = {
      afterArchiveLock: async () => {
        seams.current = {};
      },
    };
    await build(h);
    expect((await row(id)).state).toBe("ready");
    // Re-running the final step of generation 1 now finds it not building: nothing changes.
    const again = await h.pg.transaction("export", async (tx) =>
      ok(
        await tx.markArchiveReady(id, 1, {
          sizeBytes: 1024,
          partCount: 1,
          sha256: "f".repeat(64),
          builtAt: new Date(h.clock.now()).toISOString(),
          expiresAt: new Date(h.clock.now() + 3_600_000).toISOString(),
        }),
      ),
    );
    expect(again).toEqual({ ok: true, value: false });
    expect(await accuracyExports(id)).toBe(1);
  });
});
