// Step 47 (database job, Bolt 26): the part record against real PostgreSQL (security-design
// section 6; infrastructure R-14). Parts recorded at once by many requests all end in
// `partsServed`, and `downloaded` is reached exactly once. Synthetic data only.
import type { StaffId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { bill } from "../../unit/test-set-quality/store/storeContract";
import { archiveOf } from "../../unit/test-set-quality/store/storeContractBolt25";
import { pgStoreAllRoles, truncateAll } from "./bolt25Db";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const T0 = "2026-12-13T10:00:00.000Z";
const STAFF = "stf_PartsStaff000000000000" as StaffId;
const PARTS = 24;

describeDb("export parts (real PostgreSQL)", () => {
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

  it("keeps every part recorded at once, and reaches downloaded exactly once", async () => {
    const store = await pgStoreAllRoles(db);
    const b = bill();
    const a = archiveOf({ createdBy: STAFF });
    await store.transaction("app", async (tx) => {
      await tx.insertBill(b);
      await tx.startArchive(a, [b.testBillId], T0);
      return ok(undefined);
    });
    const claim = await store.transaction("export", async (tx) =>
      ok(await tx.claimArchive(T0, 1_800_000, 3)),
    );
    const generation = claim.ok ? claim.value.claimed!.generation : 0;
    await store.transaction("export", async (tx) =>
      ok(
        await tx.markArchiveReady(a.exportId, generation, {
          sizeBytes: PARTS * 4 * 1024 * 1024,
          partCount: PARTS,
          sha256: "e".repeat(64),
          builtAt: T0,
          expiresAt: "2026-12-13T11:00:00.000Z",
        }),
      ),
    );
    // Every part twice, all at once, in a shuffled order.
    const order = [...Array(PARTS).keys(), ...Array(PARTS).keys()]
      .map((i) => i + 1)
      .sort((x, y) => ((x * 7919) % 13) - ((y * 7919) % 13));
    const answers = await Promise.all(
      order.map((n) =>
        store.transaction("app", async (tx) =>
          ok(await tx.recordPart(a.exportId, generation, n, "2026-12-13T10:30:00.000Z")),
        ),
      ),
    );
    const downloaded = answers.filter((x) => x.ok && x.value?.state === "downloaded");
    expect(downloaded).toHaveLength(1);
    const row = await db
      .admin()
      .query("SELECT state, parts_served, closed_at FROM test_set.ts_export_archive");
    expect(row.rows[0].state).toBe("downloaded");
    expect(row.rows[0].parts_served).toBe("ffffff");
    // After downloaded, a part is no longer recorded.
    const again = await store.transaction("app", async (tx) =>
      ok(await tx.recordPart(a.exportId, generation, 1, "2026-12-13T10:31:00.000Z")),
    );
    expect(again).toEqual({ ok: true, value: undefined });
    await store.close();
  });
});
