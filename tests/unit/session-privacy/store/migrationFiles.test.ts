// Step 10 (unit part, completed at Step 16): the committed session-privacy migrations and the
// bootstrap read without a database. They set no password (R-04), use the planned names and grant
// nothing to PUBLIC. The database tests in tests/db/session-privacy/ apply them.
import { readFileSync } from "node:fs";
import {
  readSessionMigrations,
  SESSION_BOOTSTRAP_FILE,
  SESSION_MIGRATION_PLAN,
} from "@/units/session-privacy/store/migrate";

const withoutComments = (sql: string) =>
  sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

describe("the session-privacy migration files", () => {
  it("reads migration 0001 first, with a checksum, under the planned table and migration login", () => {
    const files = readSessionMigrations();
    expect(files.map((f) => f.name)).toEqual(["0001_tables_roles_grants.sql"]);
    expect(files[0]?.id).toBe(1);
    expect(files[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(SESSION_MIGRATION_PLAN).toMatchObject({
      table: "session_privacy.sp_schema_migrations",
      ownerRole: "session_privacy_migrate",
      firstFile: "0001_tables_roles_grants.sql",
    });
  });

  it("sets no password in the migration or the bootstrap, and grants nothing to PUBLIC (R-04)", () => {
    const migration = withoutComments(readSessionMigrations()[0]?.sql ?? "");
    const bootstrap = withoutComments(readFileSync(SESSION_BOOTSTRAP_FILE, "utf8"));
    for (const sql of [migration, bootstrap]) {
      expect(sql).not.toMatch(/PASSWORD/i);
      expect(sql).not.toMatch(/GRANT[^;]*TO\s+PUBLIC/i);
    }
    expect(bootstrap).toMatch(/REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
    expect(migration).toMatch(/CONNECTION LIMIT 20/);
    expect(migration).toMatch(/CONNECTION LIMIT 38/);
  });

  it("refuses a folder whose first file is not the planned one", () => {
    expect(() => readSessionMigrations("migrations/session-feedback-insights")).toThrow(
      "the first session-privacy migration must be 0001_tables_roles_grants.sql",
    );
  });
});
