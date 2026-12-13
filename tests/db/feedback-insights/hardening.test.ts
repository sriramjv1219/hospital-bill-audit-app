// Plan Step 8: function hardening and time limits (security-design sections 2 and 10; R-09;
// performance-design section 5; TS-2).
import { createRecordPool, type RecordPool } from "@/units/feedback-insights/store/pg/pool";
import { createRecordTestDatabase, describeDb, type RecordTestDatabase } from "./recordDbHarness";

jest.setTimeout(300_000);

describeDb("record-store function hardening", () => {
  let db: RecordTestDatabase;
  beforeAll(async () => {
    db = await createRecordTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("makes every function SECURITY DEFINER with pg_temp last on its search_path", async () => {
    const rows = await db.admin().query(`
      SELECT p.proname, p.prosecdef, p.proconfig FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'record_store'`);
    expect(rows.rows.length).toBeGreaterThanOrEqual(14);
    for (const row of rows.rows as { proname: string; prosecdef: boolean; proconfig: string[] }[]) {
      expect([row.proname, row.prosecdef]).toEqual([row.proname, true]);
      expect([row.proname, row.proconfig]).toEqual([
        row.proname,
        ["search_path=record_store, pg_temp"],
      ]);
    }
  });

  it("keeps routine cleanup on for every record table (NFR8.2)", async () => {
    const deletion = await db.as("hbc_rec_deletion");
    const upkeep = await deletion.query("SELECT * FROM record_store.record_store_upkeep()");
    expect(upkeep.rows.map((r) => r.table_name)).toEqual([
      "deletion_runs",
      "record_groups",
      "records",
    ]);
    expect(upkeep.rows.every((r) => r.cleanup_on === true)).toBe(true);
  });

  describe("time limits", () => {
    beforeAll(async () => {
      // A test-only slow function, made by the owner and granted to the writer and the reader.
      const admin = db.admin();
      await admin.query(`
        CREATE FUNCTION record_store.test_sleep(seconds double precision) RETURNS void
        LANGUAGE sql AS $$ SELECT pg_sleep(seconds) $$`);
      await admin.query(
        "ALTER FUNCTION record_store.test_sleep(double precision) OWNER TO hbc_rec_owner",
      );
      await admin.query(
        "GRANT EXECUTE ON FUNCTION record_store.test_sleep(double precision) TO hbc_rec_writer, hbc_rec_reader",
      );
    });
    afterAll(async () => {
      await db.admin().query("DROP FUNCTION IF EXISTS record_store.test_sleep(double precision)");
    });

    it("cancels the writer's statement at 4 s", async () => {
      const writer = await db.as("hbc_rec_writer");
      const started = Date.now();
      await expect(writer.query("SELECT record_store.test_sleep(6)")).rejects.toMatchObject({
        code: "57014",
      });
      expect(Date.now() - started).toBeLessThan(5_900);
    });

    it("cancels the reader's statement at 15 s, not before", async () => {
      const reader = await db.as("hbc_rec_reader");
      await expect(reader.query("SELECT record_store.test_sleep(5)")).resolves.toBeDefined();
      await expect(reader.query("SELECT record_store.test_sleep(17)")).rejects.toMatchObject({
        code: "57014",
      });
    });

    it("destroys a connection whose query hit the client time limit, and the next call uses a new one", async () => {
      const made = createRecordPool("reader", {
        connectionString: await db.urlFor("hbc_rec_reader"),
        max: 1,
        profile: "test",
      });
      if (!made.ok) throw new Error(made.error.reason);
      const pool: RecordPool = made.value;
      try {
        const before = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        // The role's server limit binds honest clients only (R-09): lift it for this one session,
        // so the client's own 15 s limit is the one that fires.
        expect((await pool.query("SET statement_timeout = 0")).ok).toBe(true);
        const slow = await pool.query("SELECT record_store.test_sleep(18)");
        expect(slow).toEqual({
          ok: false,
          error: expect.objectContaining({ code: "STORE_UNAVAILABLE" }),
        });
        const after = await pool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        expect(before.ok && after.ok).toBe(true);
        if (before.ok && after.ok) expect(after.value[0].pid).not.toBe(before.value[0].pid);
      } finally {
        await pool.end();
      }
    });
  });
});

describe("record pool settings (NFR7.1)", () => {
  it("refuses a plain connection outside the test profile and accepts verify-full", () => {
    const plain = createRecordPool("writer", {
      connectionString: "postgres://hbc_rec_writer@db.invalid/records",
      max: 2,
      profile: "launch",
    });
    expect(plain).toEqual({
      ok: false,
      error: expect.objectContaining({ code: "VALIDATION_FAILED" }),
    });
    const required = createRecordPool("writer", {
      connectionString: "postgres://hbc_rec_writer@db.invalid/records?sslmode=require",
      max: 2,
      profile: "skeleton",
    });
    expect(required.ok).toBe(false);
    const verified = createRecordPool("writer", {
      connectionString: "postgres://hbc_rec_writer@db.invalid/records?sslmode=verify-full",
      max: 2,
      profile: "launch",
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) void verified.value.end();
  });

  it("refuses a missing variable and an oversized pool", () => {
    expect(createRecordPool("reader", { max: 1, env: {}, profile: "test" }).ok).toBe(false);
    expect(
      createRecordPool("reader", { connectionString: "postgres://x@y/z", max: 9, profile: "test" })
        .ok,
    ).toBe(false);
  });
});
