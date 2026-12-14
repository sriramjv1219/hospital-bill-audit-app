// Step 47 (database job, Bolt 26): the export claim against real PostgreSQL (security-design
// section 6; infrastructure R-12, R-13; reliability-design section 11). Two claim ticks during one
// build give one generation; a second building archive waits while the first makes progress; two
// claimers at the same moment on two archives end with one claim; a third stall fails the archive.
// Synthetic data only.
import type { ExportId, StaffId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { TestSetTx } from "@/units/test-set-quality/store/store";
import { bill } from "../../unit/test-set-quality/store/storeContract";
import { archiveOf } from "../../unit/test-set-quality/store/storeContractBolt25";
import { pgStoreAllRoles, truncateAll } from "./bolt25Db";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const T0 = "2026-12-13T10:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
const MIN = 60_000;
const STALL = 30 * MIN;
const staff = (n: number) => `stf_ClaimStaff${String(n).padStart(12, "0")}` as StaffId;

describeDb("export claims (real PostgreSQL)", () => {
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

  async function setUp(
    n: number,
  ): Promise<{ store: Awaited<ReturnType<typeof pgStoreAllRoles>>; ids: ExportId[] }> {
    const store = await pgStoreAllRoles(db);
    const b = bill();
    const ids: ExportId[] = [];
    await store.transaction("app", async (tx) => {
      await tx.insertBill(b);
      for (let i = 0; i < n; i += 1) {
        const a = archiveOf({ createdBy: staff(i), createdAt: at(i * 1000) });
        await tx.startArchive(a, [b.testBillId], T0);
        ids.push(a.exportId);
      }
      return ok(undefined);
    });
    return { store, ids };
  }

  const claim = (store: Awaited<ReturnType<typeof pgStoreAllRoles>>, now: string) =>
    store.transaction("export", async (tx: TestSetTx) => ok(await tx.claimArchive(now, STALL, 3)));

  it("gives one generation to two claim ticks during one build", async () => {
    const { store, ids } = await setUp(1);
    const first = await claim(store, at(MIN));
    expect(first.ok && first.value.claimed).toMatchObject({ exportId: ids[0], generation: 1 });
    // The build refreshes its progress; the next ticks find nothing to claim.
    await store.transaction("export", async (tx) =>
      ok(await tx.refreshArchive(ids[0], 1, at(2 * MIN))),
    );
    const [a, b] = await Promise.all([claim(store, at(3 * MIN)), claim(store, at(3 * MIN))]);
    expect(a.ok && a.value.claimed).toBeUndefined();
    expect(b.ok && b.value.claimed).toBeUndefined();
    const row = await db
      .admin()
      .query("SELECT generation, attempts FROM test_set.ts_export_archive");
    expect(row.rows[0]).toEqual({ generation: 1, attempts: 1 });
    await store.close();
  });

  it("does not claim a second building archive while the first makes progress", async () => {
    const { store, ids } = await setUp(2);
    const first = await claim(store, at(MIN));
    expect(first.ok && first.value.claimed?.exportId).toBe(ids[0]);
    const second = await claim(store, at(2 * MIN));
    expect(second.ok && second.value.claimed).toBeUndefined();
    // The first becomes ready; the second is claimed on the next tick.
    await store.transaction("export", async (tx) =>
      ok(
        await tx.markArchiveReady(ids[0], 1, {
          sizeBytes: 2048,
          partCount: 1,
          sha256: "e".repeat(64),
          builtAt: at(3 * MIN),
          expiresAt: at(63 * MIN),
        }),
      ),
    );
    const next = await claim(store, at(4 * MIN));
    expect(next.ok && next.value.claimed?.exportId).toBe(ids[1]);
    await store.close();
  });

  it("ends two claimers on two archives at the same moment with exactly one claim", async () => {
    const { store, ids } = await setUp(2);
    const answers = await Promise.all([claim(store, at(MIN)), claim(store, at(MIN))]);
    const claimed = answers.flatMap((a) =>
      a.ok && a.value.claimed ? [a.value.claimed.exportId] : [],
    );
    expect(claimed).toEqual([ids[0]]);
    const rows = await db
      .admin()
      .query("SELECT export_id, generation FROM test_set.ts_export_archive ORDER BY created_at");
    expect(rows.rows.map((r) => r.generation)).toEqual([1, 0]);
    await store.close();
  });

  it("takes a stalled build over, and fails it at the third stall", async () => {
    const { store, ids } = await setUp(1);
    for (let i = 1; i <= 3; i += 1) {
      const c = await claim(store, at(i * 31 * MIN));
      expect(c.ok && c.value.claimed).toMatchObject({
        exportId: ids[0],
        generation: i,
        attempts: i,
      });
    }
    const last = await claim(store, at(4 * 31 * MIN));
    expect(last.ok && last.value).toEqual({ failed: [ids[0]] });
    const row = await db.admin().query("SELECT state, closed_at FROM test_set.ts_export_archive");
    expect(row.rows[0].state).toBe("failed");
    await store.close();
  });
});
