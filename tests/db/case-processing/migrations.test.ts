// Step 12: case-processing's bootstrap and migrations (NFR7.1, NFR7.2, NFR3.10; CN-CP7). A database
// of its own, from empty. Synthetic data only.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readMigrations } from "@/contracts/server/store/migrate";
import {
  applyProcessingMigrations,
  PROCESSING_MIGRATION_PLAN,
  readProcessingMigrations,
} from "@/units/case-processing/store/migrate";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";

jest.setTimeout(120_000);

const TABLES = [
  "processing_job",
  "session_processing",
  "processing_rate_count",
  "processing_closed_session",
  "scheduled_job_run",
  "worker_heartbeat",
  "cp_schema_migrations",
];

async function schemaShape(db: CpTestDatabase): Promise<string[]> {
  const rows = await db.admin().query(`
    SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'case_processing' ORDER BY c.relname`);
  return rows.rows.map((r) => `${r.relname}:${r.relkind}`);
}

describeDb("case-processing bootstrap and migrations", () => {
  let db: CpTestDatabase;
  beforeAll(async () => {
    db = await createCpTestDatabase({ migrate: false });
  });
  afterAll(async () => {
    await db.drop();
  });

  it("bootstraps an empty schema owned by cp_owner, with no right for PUBLIC", async () => {
    const schema = await db.admin().query(`
      SELECT pg_get_userbyid(nspowner) AS owner, nspacl::text AS acl
      FROM pg_namespace WHERE nspname = 'case_processing'`);
    expect(schema.rows[0].owner).toBe("cp_owner");
    expect(String(schema.rows[0].acl ?? "")).not.toMatch(/(^|[{,])=/);
    expect(await schemaShape(db)).toEqual([]);
  });

  it("applies every file from empty under cp_migrate and records each one", async () => {
    const report = await db.migrate();
    expect(report.applied).toEqual(readProcessingMigrations().map((m) => m.name));
    expect(report.applied[0]).toBe("0001_tables_roles_grants.sql");
    const rows = await db
      .admin()
      .query("SELECT name FROM case_processing.cp_schema_migrations ORDER BY id");
    expect(rows.rows.map((r) => r.name)).toEqual(report.applied);
  });

  it("creates the six tables, the three indexes and makes cp_owner the owner of all", async () => {
    const shape = await schemaShape(db);
    for (const table of TABLES) expect(shape).toContain(`${table}:r`);
    for (const index of [
      "processing_job_queue",
      "processing_job_session",
      "processing_job_lease",
    ]) {
      expect(shape).toContain(`${index}:i`);
    }
    const owner = await db.admin().query(`
      SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'case_processing'`);
    expect(owner.rows.map((r) => r.owner)).toEqual(["cp_owner"]);
    const partial = await db.admin().query(`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'case_processing' AND indexname IN ('processing_job_queue', 'processing_job_lease')
      ORDER BY indexname`);
    expect(partial.rows[0].indexdef).toMatch(/WHERE \(state = 'running'::text\)/);
    expect(partial.rows[1].indexdef).toMatch(
      /\(queued_at, job_id\) WHERE \(state = 'queued'::text\)/,
    );
  });

  it("applies nothing on a second run, and a second bootstrap changes nothing", async () => {
    const before = await schemaShape(db);
    await db.bootstrap();
    const report = await db.migrate();
    expect(report.applied).toEqual([]);
    expect(report.alreadyApplied).toHaveLength(readProcessingMigrations().length);
    expect(await schemaShape(db)).toEqual(before);
  });

  it("refuses a file that changed after it was applied, and runs nothing", async () => {
    const changed = readProcessingMigrations().map((m) =>
      m.id === 1 ? { ...m, sql: `${m.sql}\n-- changed`, checksum: "0".repeat(64) } : m,
    );
    await expect(applyProcessingMigrations(await db.urlFor("cp_migrate"), changed)).rejects.toThrow(
      /0001_tables_roles_grants\.sql changed after it was applied/,
    );
  });

  it("rolls a failing migration back whole, leaving the schema unchanged", async () => {
    const before = await schemaShape(db);
    const dir = mkdtempSync(path.join(tmpdir(), "cp-migrations-"));
    try {
      for (const m of readProcessingMigrations()) writeFileSync(path.join(dir, m.name), m.sql);
      const next = String(readProcessingMigrations().length + 1).padStart(4, "0");
      writeFileSync(
        path.join(dir, `${next}_failing.sql`),
        "CREATE TABLE case_processing.half_made (id integer);\nSELECT no_such_function();\n",
      );
      const migrations = readMigrations(dir, PROCESSING_MIGRATION_PLAN);
      await expect(
        applyProcessingMigrations(await db.urlFor("cp_migrate"), migrations),
      ).rejects.toThrow();
      expect(await schemaShape(db)).toEqual(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses numbering gaps and a wrong first file before touching the database", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cp-migrations-"));
    try {
      writeFileSync(path.join(dir, "0001_tables_roles_grants.sql"), "SELECT 1;");
      writeFileSync(path.join(dir, "0003_gap.sql"), "SELECT 1;");
      expect(() => readMigrations(dir, PROCESSING_MIGRATION_PLAN)).toThrow(/1, 2, 3 in order/);
      rmSync(path.join(dir, "0001_tables_roles_grants.sql"));
      rmSync(path.join(dir, "0003_gap.sql"));
      writeFileSync(path.join(dir, "0001_other.sql"), "SELECT 1;");
      expect(() => readMigrations(dir, PROCESSING_MIGRATION_PLAN)).toThrow(
        /must be 0001_tables_roles_grants/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates a second database on the same server, where the data roles already exist", async () => {
    const second = await createCpTestDatabase();
    try {
      const shape = await schemaShape(second);
      for (const table of TABLES) expect(shape).toContain(`${table}:r`);
    } finally {
      await second.drop();
    }
  });
});
