// Step 8: the test-set migrations (Q5; cicd stage 4 "Migrations"). A database of its own, from empty.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyTestSetMigrations,
  readTestSetMigrations,
} from "@/units/test-set-quality/store/migrate";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const FAILING = path.join(
  process.cwd(),
  "tests/fixtures/synthetic/test-set-quality/migrations-failing",
);

async function schemaShape(db: TsTestDatabase): Promise<string[]> {
  const rows = await db.admin().query(`
    SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'test_set' ORDER BY c.relname`);
  return rows.rows.map((r) => `${r.relname}:${r.relkind}`);
}

describeDb("test-set migrations", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase({ migrate: false });
  });
  afterAll(async () => {
    await db.drop();
  });

  it("applies every file from empty, in order, and records each one", async () => {
    const report = await applyTestSetMigrations(db.url);
    expect(report.applied).toEqual([
      "0001_roles.sql",
      "0002_register_and_labels.sql",
      "0003_withdrawal_sink_exports.sql",
      "0004_runs_promotions_exports.sql",
      "0005_label_drafts.sql",
    ]);
    const rows = await db
      .admin()
      .query("SELECT name FROM test_set.ts_schema_migrations ORDER BY id");
    expect(rows.rows.map((r) => r.name)).toEqual(report.applied);
  });

  it("applies nothing on a second run", async () => {
    const report = await applyTestSetMigrations(db.url);
    expect(report.applied).toEqual([]);
    expect(report.alreadyApplied).toHaveLength(5);
  });

  it("refuses a file that changed after it was applied, and runs nothing", async () => {
    const changed = readTestSetMigrations().map((m) =>
      m.id === 2 ? { ...m, sql: `${m.sql}\n-- changed`, checksum: "0".repeat(64) } : m,
    );
    await expect(applyTestSetMigrations(db.url, changed)).rejects.toThrow(
      /0002_register_and_labels\.sql changed after it was applied/,
    );
  });

  it("rolls a failing file back whole, leaving the schema exactly as before", async () => {
    const before = await schemaShape(db);
    await expect(applyTestSetMigrations(db.url, readTestSetMigrations(FAILING))).rejects.toThrow();
    expect(await schemaShape(db)).toEqual(before);
    const recorded = await db
      .admin()
      .query("SELECT count(*)::int AS n FROM test_set.ts_schema_migrations");
    expect(recorded.rows[0].n).toBe(5);
  });

  it("applies 0001_roles.sql again on a second database of the same server", async () => {
    const second = await createTsTestDatabase();
    try {
      const roles = await second
        .admin()
        .query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'hbc_ts_%'");
      expect(roles.rows[0].n).toBe(6);
    } finally {
      await second.drop();
    }
  });

  it("owns every test-set table, index and function by hbc_ts_owner", async () => {
    const owners = await db.admin().query(`
      SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'test_set'
      UNION
      SELECT DISTINCT pg_get_userbyid(p.proowner) FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'test_set'`);
    expect(owners.rows.map((r) => r.owner)).toEqual(["hbc_ts_owner"]);
  });

  it("refuses a numbering gap and a first file other than 0001_roles.sql", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ts-migrations-"));
    try {
      writeFileSync(path.join(dir, "0001_roles.sql"), "SELECT 1;");
      writeFileSync(path.join(dir, "0003_late.sql"), "SELECT 1;");
      expect(() => readTestSetMigrations(dir)).toThrow(/1, 2, 3 in order/);
      rmSync(path.join(dir, "0001_roles.sql"));
      rmSync(path.join(dir, "0003_late.sql"));
      writeFileSync(path.join(dir, "0001_tables.sql"), "SELECT 1;");
      expect(() => readTestSetMigrations(dir)).toThrow(/0001_roles\.sql/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
