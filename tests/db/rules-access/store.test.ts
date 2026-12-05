// Step 6 (database job): the store contract against real PostgreSQL, plus what only a real database
// can show: two writers and the lock wait, the 90 s limit, the in-force index, a store that is down,
// and the access path under the restricted roles. Synthetic data only.
import { newId } from "@/contracts/server/ids/newId";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";
import type { LockLimits } from "@/units/rules-access/store/store";
import { seedLibrary } from "../../unit/rules-access/performance/seed";
import { describeStoreContract } from "../../unit/rules-access/store/storeContract";
import { describeChangesContract } from "../../unit/rules-access/store/changesContract";
import { BUILDER, NOW, applyEdits, refAdd } from "../../unit/rules-access/helpers";
import { Pool } from "pg";
import { adminUrl, createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

describeDb("the PostgreSQL store", () => {
  describeStoreContract("PostgreSQL", async (limits: LockLimits) => {
    const db = await createTestDatabase();
    const store = new PgRulesAccessStore({ connectionString: db.url, limits, max: 6 });
    return {
      store,
      cleanup: async () => {
        await store.close();
        await db.drop();
      },
    };
  });

  describeChangesContract("PostgreSQL", async (limits: LockLimits) => {
    const db = await createTestDatabase();
    const store = new PgRulesAccessStore({ connectionString: db.url, limits, max: 6 });
    return {
      store,
      cleanup: async () => {
        await store.close();
        await db.drop();
      },
    };
  });

  describe("beyond the contract", () => {
    let db: TestDatabase;
    let store: PgRulesAccessStore;
    beforeEach(async () => {
      db = await createTestDatabase();
      store = new PgRulesAccessStore({ connectionString: db.url, max: 6 });
    });
    afterEach(async () => {
      await store.close();
      await db.drop();
    });

    it("uses the in-force index for an item's lookup once the table is real-sized (performance design 2)", async () => {
      // Seed through the store itself, so the rows are as real as production's.
      await seedLibrary(store, { catalogue: 20_000, references: 5_000 });
      const pool = db.pool();
      await pool.query("ANALYZE library_revisions");
      const plan = await pool.query(
        `EXPLAIN SELECT revision FROM library_revisions
          WHERE item_type = 'catalogue-entry' AND item_key = 'synthetic-entry-010000'
            AND effective_from <= '2026-12-02'
          ORDER BY effective_from DESC, revision DESC LIMIT 1`,
      );
      const text = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(text).toMatch(/Index (Only )?Scan.*library_revisions_in_force/);
      expect(text).not.toMatch(/Seq Scan/);
    });

    it("answers STORE_UNAVAILABLE for every call when the store is down, after its retries (NFR3.1)", async () => {
      const down = new PgRulesAccessStore({
        connectionString: "postgres://postgres:x@127.0.0.1:1/none",
        max: 1,
      });
      const started = Date.now();
      expect(await down.latestVersion()).toMatchObject({
        ok: false,
        error: { code: "STORE_UNAVAILABLE" },
      });
      expect(Date.now() - started).toBeGreaterThanOrEqual(600); // 100 + 200 + 400 ms of backoff
      expect(await down.ping()).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
      expect(await down.snapshotRows(1, "2026-12-02")).toMatchObject({
        ok: false,
        error: { code: "STORE_UNAVAILABLE" },
      });
      expect(
        await down.withLibraryLock(async () => ({ ok: true as const, value: 1 })),
      ).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
      await down.close();
    });

    it("never lets a raw database error out: a refused write is a typed failure with a fixed reason", async () => {
      const result = await store.withLibraryLock((tx) =>
        tx.insertRevisions(7, [
          {
            itemType: "reference-item",
            itemKey: "gst-rate/a",
            revision: 1,
            value: {},
            ended: false,
            source: "s",
            effectiveFrom: "2026-01-01",
            owner: BUILDER,
            reviewDate: "2027-01-01",
          },
        ]),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("INTERNAL");
        expect(result.error.reason).toBe("the store refused the request");
      }
    });

    it("keeps dates as day strings and instants as ISO strings whatever the server's time zone", async () => {
      await applyEdits(store, [
        refAdd("gst-rate", "a", { rate: 0.1 }, {}, { effectiveFrom: "2026-03-01" }),
      ]);
      const rows = await store.snapshotRows(1, "2026-12-31");
      expect(rows.ok && rows.value.rows[0].effectiveFrom).toBe("2026-03-01");
      expect(rows.ok && rows.value.rows[0].reviewDate).toBe("2027-01-01");
      const version = await store.latestVersion();
      expect(version.ok && version.value?.publishedAt).toBe(NOW.toISOString());
    });

    it("works under the app role's rights and not beyond them (least privilege)", async () => {
      const admin = db.pool();
      // Roles belong to the whole server, so these are named for this database and dropped after.
      const suffix = db.name.replace(/[^a-z0-9_]/g, "");
      const appLogin = `app_login_${suffix}`;
      const workerLogin = `worker_login_${suffix}`;
      // A password made now for this run only; it is never written anywhere.
      const password = `t${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
      await admin.query(`CREATE ROLE ${appLogin} LOGIN PASSWORD '${password}' IN ROLE hbc_app`);
      await admin.query(
        `CREATE ROLE ${workerLogin} LOGIN PASSWORD '${password}' IN ROLE hbc_worker`,
      );
      const withRole = (role: string) => {
        const url = new URL(db.url);
        url.username = role;
        url.password = password;
        return new PgRulesAccessStore({ connectionString: url.toString(), max: 2 });
      };
      const app = withRole(appLogin);
      const worker = withRole(workerLogin);
      try {
        const done = await applyEdits(app, [refAdd("gst-rate", "a", { rate: 0.1 })]);
        expect(done.published.ok).toBe(true);
        expect((await worker.latestVersion()).ok).toBe(true);
        const read = await worker.snapshotRows(1, "2026-12-31");
        expect(read.ok && read.value.rows).toHaveLength(1);
        // The worker only reads: a write is refused by the database.
        const refused = await worker.saveProposedChange({
          changeId: newId("ChangeId"),
          kind: "edit",
          status: "proposed",
          edits: [
            {
              targetType: "labelling-settings",
              targetKey: "settings",
              operation: "add",
              after: { a: 1 },
            },
          ],
          why: "w",
          source: "s",
          proposedBy: BUILDER,
          proposedAt: NOW.toISOString(),
          selfApproved: false,
        });
        expect(refused.ok).toBe(false);
      } finally {
        await app.close();
        await worker.close();
        await db.drop();
        const server = new Pool({ connectionString: adminUrl(), max: 1 });
        await server.query(`DROP ROLE IF EXISTS ${appLogin}`);
        await server.query(`DROP ROLE IF EXISTS ${workerLogin}`);
        await server.end();
      }
    });

    it("does not start a transaction that has to wait past the lock limit: the waiter gets LIBRARY_BUSY and the holder is unharmed", async () => {
      const impatient = new PgRulesAccessStore({
        connectionString: db.url,
        max: 4,
        limits: { lockWaitMs: 400, transactionMs: 90_000 },
      });
      try {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let entered!: () => void;
        const inside = new Promise<void>((resolve) => (entered = resolve));
        const holder = store.withLibraryLock(async () => {
          entered();
          await gate;
          return { ok: true as const, value: "held" };
        });
        await inside;
        const started = Date.now();
        const waiter = await impatient.withLibraryLock(async () => ({
          ok: true as const,
          value: "never",
        }));
        expect(waiter).toMatchObject({ ok: false, error: { code: "LIBRARY_BUSY" } });
        expect(Date.now() - started).toBeGreaterThanOrEqual(350);
        release();
        expect(await holder).toEqual({ ok: true, value: "held" });
      } finally {
        await impatient.close();
      }
    });
  });
});
