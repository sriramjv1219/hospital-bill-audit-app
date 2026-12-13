// Step 5: the record-store migrations (cicd-pipeline section 3; Infra R-04; NFR7.3). A database of
// its own on the throwaway server, from empty.
import {
  readRecordMigrations,
  applyRecordMigrations,
} from "@/units/feedback-insights/store/migrate";
import { createRecordTestDatabase, describeDb, type RecordTestDatabase } from "./recordDbHarness";

jest.setTimeout(120_000);

describeDb("record-store migrations", () => {
  let db: RecordTestDatabase;
  beforeAll(async () => {
    db = await createRecordTestDatabase({ migrate: false });
  });
  afterAll(async () => {
    await db.drop();
  });

  it("applies the sequence from empty, in order, and records each file", async () => {
    const report = await applyRecordMigrations(db.url);
    expect(report.applied).toEqual([
      "0001_roles.sql",
      "0002_tables.sql",
      "0003_functions.sql",
      "0004_grants.sql",
    ]);
    const rows = await db
      .admin()
      .query("SELECT id, name FROM record_store.record_migrations ORDER BY id");
    expect(rows.rows.map((r) => r.name)).toEqual(report.applied);
  });

  it("applies nothing on a second run", async () => {
    const report = await applyRecordMigrations(db.url);
    expect(report.applied).toEqual([]);
    expect(report.alreadyApplied).toHaveLength(4);
  });

  it("refuses a file that changed after it was applied, and runs nothing", async () => {
    const changed = readRecordMigrations().map((m) =>
      m.id === 2 ? { ...m, sql: `${m.sql}\n-- changed`, checksum: "0".repeat(64) } : m,
    );
    await expect(applyRecordMigrations(db.url, changed)).rejects.toThrow(
      /0002_tables\.sql changed after it was applied/,
    );
  });

  it("applies 0001_roles.sql to a second database of the same server (idempotent roles)", async () => {
    const second = await createRecordTestDatabase();
    try {
      const roles = await second
        .admin()
        .query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'hbc_rec_%'");
      expect(roles.rows[0].n).toBe(6);
    } finally {
      await second.drop();
    }
  });

  it("owns every record table and function by hbc_rec_owner", async () => {
    const owners = await db.admin().query(`
      SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'record_store'
      UNION
      SELECT DISTINCT pg_get_userbyid(p.proowner) FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'record_store'`);
    expect(owners.rows.map((r) => r.owner)).toEqual(["hbc_rec_owner"]);
  });

  it("has no time column and no trigger on any record table (NFR7.3)", async () => {
    const timeColumns = await db.admin().query(`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'record_store'
        AND table_name IN ('records', 'record_groups', 'insurance_total', 'record_clock')
        AND (data_type LIKE 'timestamp%' AND column_name <> 'delete_by'
             OR column_name ~ '(created|updated|inserted|stored)')`);
    expect(timeColumns.rows).toEqual([]);
    const triggers = await db.admin().query(`
      SELECT tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'record_store' AND NOT t.tgisinternal`);
    expect(triggers.rows).toEqual([]);
  });

  it("starts with a total of 0 in one field and a clock offset of 0", async () => {
    const total = await db.admin().query("SELECT * FROM record_store.insurance_total");
    expect(total.rows).toEqual([{ count: "0" }]);
    const clock = await db.admin().query("SELECT * FROM record_store.record_clock");
    expect(clock.rows).toEqual([{ offset_seconds: 0 }]);
    const records = await db.admin().query("SELECT count(*)::int AS n FROM record_store.records");
    expect(records.rows[0].n).toBe(0);
  });
});
