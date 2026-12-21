// Step 8: document-intake's migrations and roles (NFR7.2, NFR7.14, NFR8.4; infra R-05). A database of
// its own, from empty. Synthetic data only.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readMigrations } from "@/contracts/server/store/migrate";
import {
  applyIntakeMigrations,
  INTAKE_MIGRATION_PLAN,
  readIntakeMigrations,
} from "@/units/document-intake/store/migrate";
import { createDiTestDatabase, describeDb, sqlState, type DiTestDatabase } from "./diDbHarness";

jest.setTimeout(120_000);

const SESSION = `ses_${"A".repeat(22)}`;

async function schemaShape(db: DiTestDatabase): Promise<string[]> {
  const rows = await db.admin().query(`
    SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'document_intake' ORDER BY c.relname`);
  return rows.rows.map((r) => `${r.relname}:${r.relkind}`);
}

describeDb("document-intake migrations", () => {
  let db: DiTestDatabase;
  beforeAll(async () => {
    db = await createDiTestDatabase({ migrate: false });
  });
  afterAll(async () => {
    await db.drop();
  });

  it("applies every file from empty under di_migrate and records each one", async () => {
    const report = await db.migrate();
    expect(report.applied).toEqual(readIntakeMigrations().map((m) => m.name));
    expect(report.applied[0]).toBe("0001_schema_and_grants.sql");
    const rows = await db
      .admin()
      .query("SELECT name FROM document_intake.di_schema_migrations ORDER BY id");
    expect(rows.rows.map((r) => r.name)).toEqual(report.applied);
    const owner = await db.admin().query(`
      SELECT DISTINCT pg_get_userbyid(c.relowner) AS owner FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'document_intake'`);
    expect(owner.rows.map((r) => r.owner)).toEqual(["di_owner"]);
  });

  it("creates the Group 1 tables, the 4 permit rows and the partial unique index", async () => {
    const shape = await schemaShape(db);
    for (const table of [
      "document_checklist",
      "uploaded_document",
      "uploaded_file",
      "page",
      "renderer_permit",
      "renderer_ticket",
      "completion_arrival",
      "intake_rate_count",
    ]) {
      expect(shape).toContain(`${table}:r`);
    }
    expect(shape).toContain("one_pending_replacement:i");
    const permits = await db
      .admin()
      .query("SELECT slot FROM document_intake.renderer_permit ORDER BY slot");
    expect(permits.rows.map((r) => r.slot)).toEqual([1, 2, 3, 4]);
  });

  it("applies nothing on a second run", async () => {
    const before = await schemaShape(db);
    const report = await db.migrate();
    expect(report.applied).toEqual([]);
    expect(report.alreadyApplied).toHaveLength(readIntakeMigrations().length);
    expect(await schemaShape(db)).toEqual(before);
  });

  it("refuses a file that changed after it was applied, and runs nothing", async () => {
    const changed = readIntakeMigrations().map((m) =>
      m.id === 1 ? { ...m, sql: `${m.sql}\n-- changed`, checksum: "0".repeat(64) } : m,
    );
    await expect(applyIntakeMigrations(await db.urlFor("di_migrate"), changed)).rejects.toThrow(
      /0001_schema_and_grants\.sql changed after it was applied/,
    );
  });

  it("rolls a failing migration back whole, leaving the schema unchanged", async () => {
    const before = await schemaShape(db);
    const dir = mkdtempSync(path.join(tmpdir(), "di-migrations-"));
    try {
      for (const m of readIntakeMigrations()) writeFileSync(path.join(dir, m.name), m.sql);
      const next = String(readIntakeMigrations().length + 1).padStart(4, "0");
      writeFileSync(
        path.join(dir, `${next}_failing.sql`),
        "CREATE TABLE document_intake.half_made (id integer);\nSELECT no_such_function();\n",
      );
      const migrations = readMigrations(dir, INTAKE_MIGRATION_PLAN);
      await expect(
        applyIntakeMigrations(await db.urlFor("di_migrate"), migrations),
      ).rejects.toThrow();
      expect(await schemaShape(db)).toEqual(before);
      const recorded = await db
        .admin()
        .query("SELECT count(*)::int AS n FROM document_intake.di_schema_migrations");
      expect(recorded.rows[0].n).toBe(readIntakeMigrations().length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses numbering gaps and a wrong first file before touching the database", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "di-migrations-"));
    try {
      writeFileSync(path.join(dir, "0001_schema_and_grants.sql"), "SELECT 1;");
      writeFileSync(path.join(dir, "0003_gap.sql"), "SELECT 1;");
      expect(() => readMigrations(dir, INTAKE_MIGRATION_PLAN)).toThrow(/1, 2, 3 in order/);
      rmSync(path.join(dir, "0001_schema_and_grants.sql"));
      rmSync(path.join(dir, "0003_gap.sql"));
      writeFileSync(path.join(dir, "0001_other.sql"), "SELECT 1;");
      expect(() => readMigrations(dir, INTAKE_MIGRATION_PLAN)).toThrow(
        /must be 0001_schema_and_grants/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describeDb("document-intake roles (R-05)", () => {
  let db: DiTestDatabase;
  beforeAll(async () => {
    db = await createDiTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("lets di_web and di_worker read and write rows", async () => {
    for (const login of ["di_web", "di_worker"] as const) {
      const pool = await db.as(login);
      const id = login === "di_web" ? "A" : "B";
      expect(
        await sqlState(
          pool,
          "INSERT INTO document_intake.document_checklist (checklist_id, session_id) VALUES ($1, $2)",
          [`dcl_${id.repeat(22)}`, `ses_${id.repeat(22)}`],
        ),
      ).toBe("ok");
      expect(await sqlState(pool, "SELECT * FROM document_intake.renderer_permit")).toBe("ok");
      expect(
        await sqlState(
          pool,
          "DELETE FROM document_intake.document_checklist WHERE session_id = $1",
          [`ses_${id.repeat(22)}`],
        ),
      ).toBe("ok");
    }
  });

  it("refuses di_web and di_worker any change of structure, the migrations table and other schemas", async () => {
    for (const login of ["di_web", "di_worker"] as const) {
      const pool = await db.as(login);
      expect(await sqlState(pool, "CREATE TABLE document_intake.x (id integer)")).toBe("42501");
      expect(await sqlState(pool, "ALTER TABLE document_intake.page ADD COLUMN x integer")).toBe(
        "42501",
      );
      expect(await sqlState(pool, "DROP TABLE document_intake.page")).toBe("42501");
      expect(await sqlState(pool, "TRUNCATE document_intake.page")).toBe("42501");
      expect(await sqlState(pool, "CREATE TABLE public.x (id integer)")).toBe("42501");
      expect(await sqlState(pool, "SELECT * FROM document_intake.di_schema_migrations")).toBe(
        "42501",
      );
      expect(await sqlState(pool, "SET ROLE di_owner")).toBe("42501");
    }
  });

  it("enforces the record shape: no unknown state, no bad ID, no oversize file", async () => {
    const pool = await db.as("di_web");
    const insert = (over: Record<string, unknown>) => {
      const row = {
        file_id: `fil_${"C".repeat(22)}`,
        session_id: SESSION,
        grouping_key: "g1",
        announce_seq: 1,
        size_bytes: 1000,
        sha256: "a".repeat(64),
        chunk_size: 4194304,
        chunk_count: 1,
        announced_at: new Date(),
        last_write_at: new Date(),
        ...over,
      };
      const keys = Object.keys(row);
      return sqlState(
        pool,
        `INSERT INTO document_intake.uploaded_file (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
        Object.values(row),
      );
    };
    expect(await insert({ state: "deleted" })).toBe("23514");
    expect(await insert({ session_id: "ses_short" })).toBe("23514");
    expect(await insert({ size_bytes: 25_000_001 })).toBe("23514");
    expect(await insert({ state: "refused" })).toBe("23514");
    expect(await insert({ grouping_key: "a b" })).toBe("23514");
    expect(await insert({})).toBe("ok");
  });

  it("reads back the role settings of the infrastructure specification", async () => {
    const rows = await db.admin().query(`
      SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolconnlimit, rolconfig
      FROM pg_roles WHERE rolname LIKE 'di\\_%' ORDER BY rolname`);
    const byName = Object.fromEntries(rows.rows.map((r) => [r.rolname, r]));
    expect(byName.di_owner).toMatchObject({ rolcanlogin: false, rolsuper: false });
    const config = (name: string) => [...(byName[name].rolconfig as string[])].sort();
    expect(byName.di_web).toMatchObject({ rolcanlogin: true, rolconnlimit: 26, rolinherit: false });
    expect(config("di_web")).toEqual([
      "idle_in_transaction_session_timeout=30s",
      "lock_timeout=5s",
      "statement_timeout=5s",
    ]);
    expect(byName.di_worker).toMatchObject({ rolcanlogin: true, rolconnlimit: 6 });
    expect(config("di_worker")).toEqual(config("di_web"));
    expect(byName.di_migrate).toMatchObject({ rolcanlogin: true, rolconnlimit: 2 });
    expect(config("di_migrate")).toEqual(["idle_in_transaction_session_timeout=30s"]);
    const member = await db.admin().query(`
      SELECT m.inherit_option, m.set_option FROM pg_auth_members m
      WHERE m.roleid = 'di_owner'::regrole AND m.member = 'di_migrate'::regrole`);
    expect(member.rows).toEqual([{ inherit_option: false, set_option: true }]);
    const pool = await db.as("di_web");
    const live = await pool.query("SHOW lock_timeout");
    expect(live.rows[0].lock_timeout).toBe("5s");
  });
});
