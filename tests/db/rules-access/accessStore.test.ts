// Step 16 (database job, Bolt 12): the access store contract against real PostgreSQL, plus what only a
// real database shows: a fault between the entry and its outbox row leaves neither, the relay's calls
// are idempotent, retention through the narrow function, two first-account runs at once, and each
// store call working under the restricted role that makes it. Synthetic data only.
import { Pool } from "pg";
import { fail } from "@/contracts/server/errors/result";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import {
  describeAccessStoreContract,
  syntheticAccount,
  syntheticEntry,
  syntheticSession,
} from "../../unit/rules-access/store/accessStoreContract";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

describeDb("the PostgreSQL access store", () => {
  describeAccessStoreContract("PostgreSQL", async () => {
    const db = await createTestDatabase();
    const store = new PgAccessStore({ connectionString: db.url, max: 6 });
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
    let admin: Pool;
    let store: PgAccessStore;
    const roleStores: PgAccessStore[] = [];
    /** A store whose connections act as `role` (the five roles have no login of their own). */
    const as = (role: string) => {
      const url = new URL(db.url);
      url.searchParams.set("options", `-c role=${role}`);
      const s = new PgAccessStore({ connectionString: url.toString(), max: 2 });
      roleStores.push(s);
      return s;
    };
    beforeEach(async () => {
      db = await createTestDatabase();
      admin = db.pool();
      store = new PgAccessStore({ connectionString: db.url, max: 6 });
    });
    afterEach(async () => {
      await Promise.all(roleStores.splice(0).map((s) => s.close()));
      await store.close();
      await db.drop();
    });

    it("leaves neither the entry nor its outbox row when the outbox insert fails (BR11.2)", async () => {
      await admin.query(`
        CREATE FUNCTION test_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'injected' USING ERRCODE = '08006'; END $$;
        CREATE TRIGGER test_fail_outbox BEFORE INSERT ON access_log_outbox
          FOR EACH ROW EXECUTE FUNCTION test_fail_outbox();`);
      const entry = syntheticEntry();
      expect(await store.appendLog(entry)).toMatchObject({
        ok: false,
        error: { code: "STORE_UNAVAILABLE" },
      });
      const rows = await admin.query("SELECT count(*)::int AS n FROM access_log");
      expect(rows.rows[0].n).toBe(0);
      await admin.query("DROP TRIGGER test_fail_outbox ON access_log_outbox");
      expect((await store.appendLog(entry)).ok).toBe(true);
    });

    it("counts a retried append whose first commit landed as written, not as a duplicate", async () => {
      const entry = syntheticEntry();
      expect((await store.appendLog(entry)).ok).toBe(true);
      expect(await store.appendLog(entry)).toEqual({ ok: true, value: undefined });
      const rows = await admin.query("SELECT count(*)::int AS n FROM access_log_outbox");
      expect(rows.rows[0].n).toBe(1);
    });

    it("creates one account when two 'first account' transactions run at once (BR9.3)", async () => {
      const second = new PgAccessStore({ connectionString: db.url, max: 2 });
      roleStores.push(second);
      const createIfNone = (s: PgAccessStore) =>
        s.withAccountsLock(async (tx) => {
          const n = await tx.countAccounts();
          if (!n.ok) return n;
          if (n.value > 0) return fail("VALIDATION_FAILED", "an account exists");
          await new Promise((resolve) => setTimeout(resolve, 100));
          return tx.insertAccount(syntheticAccount());
        });
      const results = await Promise.all([createIfNone(store), createIfNone(second)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const rows = await admin.query("SELECT count(*)::int AS n FROM staff_accounts");
      expect(rows.rows[0].n).toBe(1);
    });

    it("lets the app role do the web's calls and the worker role the relay's and retention's", async () => {
      const app = as("hbc_app");
      const worker = as("hbc_worker");
      const account = syntheticAccount();
      expect((await app.withAccountsLock((tx) => tx.insertAccount(account))).ok).toBe(true);
      const session = syntheticSession(account.staffId);
      expect((await app.createSession(session)).ok).toBe(true);
      expect((await app.findSessionByTokenHash(session.tokenHash)).ok).toBe(true);
      expect((await app.touchSession(session.staffSessionId, session.startedAt)).ok).toBe(true);
      expect((await app.hit(`api:${"e".repeat(32)}`, session.startedAt)).ok).toBe(true);
      const entry = syntheticEntry({ staffId: account.staffId });
      expect((await app.appendLog(entry)).ok).toBe(true);
      expect((await app.readLog({ limit: 5 })).ok).toBe(true);
      // The app cannot mark audit copies sent or run retention; the worker can.
      expect((await app.markSent([entry.accessLogId], session.startedAt)).ok).toBe(false);
      expect((await app.runRetention()).ok).toBe(false);
      const pending = await worker.pendingOutbox(10);
      expect(pending.ok && pending.value.map((r) => r.entry)).toEqual([entry]);
      expect(await worker.markSent([entry.accessLogId], session.startedAt)).toEqual({
        ok: true,
        value: 1,
      });
      expect((await worker.runRetention()).ok).toBe(true);
    }, 30_000);

    it("removes only sent entries older than 180 days through the retention function (NFR7.8)", async () => {
      const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
      const old = syntheticEntry({ at: daysAgo(181) });
      const oldUnsent = syntheticEntry({ at: daysAgo(190) });
      const recent = syntheticEntry({ at: daysAgo(179) });
      for (const e of [old, oldUnsent, recent]) expect((await store.appendLog(e)).ok).toBe(true);
      await store.markSent([old.accessLogId, recent.accessLogId], new Date().toISOString());
      await admin.query(
        "INSERT INTO rate_counters VALUES ($1, now() - interval '5 minutes', 3), ($2, now(), 1), ($3, now() - interval '3 days', 100), ($4, now() - interval '1 day', 100)",
        [
          `sign-in:${"1".repeat(32)}`,
          `sign-in:${"2".repeat(32)}`,
          `refused:${"3".repeat(32)}`,
          `refused:${"4".repeat(32)}`,
        ],
      );
      const worker = as("hbc_worker");
      expect(await worker.runRetention()).toEqual({
        ok: true,
        value: { logRows: 1, outboxRows: 1, loginRows: 0, counterRows: 2 },
      });
      const left = await admin.query("SELECT access_log_id FROM access_log");
      expect(left.rows.map((r) => r.access_log_id).sort()).toEqual(
        [oldUnsent.accessLogId, recent.accessLogId].sort(),
      );
      expect(await worker.runRetention()).toEqual({
        ok: true,
        value: { logRows: 0, outboxRows: 0, loginRows: 0, counterRows: 0 },
      });
    }, 30_000);

    it("uses the newest-first index for a log page (performance design 4)", async () => {
      await admin.query(`
        INSERT INTO access_log (access_log_id, staff_id, at, action, target_type, outcome, channel)
        SELECT 'alg_' || lpad(to_hex(g), 22, '0'), NULL, now() - (g || ' seconds')::interval,
               'sign-in-refused', 'other', 'denied', 'web'
          FROM generate_series(1, 20000) AS g;
        ANALYZE access_log;`);
      const plan = await admin.query(
        `EXPLAIN SELECT access_log_id FROM access_log
          WHERE (at, access_log_id) < (now(), 'alg_zzzzzzzzzzzzzzzzzzzzzz')
          ORDER BY at DESC, access_log_id DESC LIMIT 51`,
      );
      const text = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");
      expect(text).toMatch(/Index (Only )?Scan.*access_log_newest/);
    }, 30_000);
  });
});
