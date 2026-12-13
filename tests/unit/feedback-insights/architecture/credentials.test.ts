// Architecture: each record-store credential variable is read only by its role's module (plan
// Step 22; NFR7.7; Infra R-10). The four function roles' variables are named once, in the pool's
// role table, and a pool is built only for the role whose client asks for it; the migration
// owner's variable is read only by the three owner commands. The checks read source files only.
import path from "node:path";
import { read, rel, ROOT, sourceFiles, withoutComments } from "./sources";

const FILES = ["app", "contracts", "units", "scripts", "components", "lib"]
  .flatMap((dir) => {
    try {
      return sourceFiles(path.join(ROOT, dir));
    } catch {
      return [];
    }
  })
  .map((file) => ({ name: rel(file), code: withoutComments(read(file)) }));

const ROLE_VARIABLES: Record<string, readonly string[]> = {
  RECORD_STORE_WRITER_DATABASE_URL: ["units/feedback-insights/store/pg/pool.ts"],
  RECORD_STORE_READER_DATABASE_URL: ["units/feedback-insights/store/pg/pool.ts"],
  RECORD_STORE_DELETION_DATABASE_URL: ["units/feedback-insights/store/pg/pool.ts"],
  RECORD_STORE_TOTAL_DATABASE_URL: ["units/feedback-insights/store/pg/pool.ts"],
  RECORD_STORE_MIGRATION_DATABASE_URL: ["scripts/feedback-insights/migrate.ts"],
};

/** Which files may build a pool for which role. */
const POOL_BUILDERS: Record<string, readonly string[]> = {
  total: ["scripts/feedback-insights/insurance-total.ts"],
};

describe("record-store credentials (NFR7.7)", () => {
  it.each(Object.entries(ROLE_VARIABLES))(
    "%s is named only in its role's module",
    (name, owners) => {
      const users = FILES.filter((f) => f.code.includes(name)).map((f) => f.name);
      expect(users).toEqual(owners);
    },
  );

  it("the pool maps each function role to its own variable", () => {
    const pool = withoutComments(read(path.join(ROOT, "units/feedback-insights/store/pg/pool.ts")));
    expect(pool).toMatch(/writer:\s*"RECORD_STORE_WRITER_DATABASE_URL"/);
    expect(pool).toMatch(/reader:\s*"RECORD_STORE_READER_DATABASE_URL"/);
    expect(pool).toMatch(/deletion:\s*"RECORD_STORE_DELETION_DATABASE_URL"/);
    expect(pool).toMatch(/total:\s*"RECORD_STORE_TOTAL_DATABASE_URL"/);
    expect(pool).not.toMatch(/MIGRATION/);
  });

  it("the migration owner's variable is read only through MIGRATION_URL_ENV by the owner commands", () => {
    const users = FILES.filter((f) => /\bMIGRATION_URL_ENV\b/.test(f.code)).map((f) => f.name);
    expect(users.sort()).toEqual(
      [
        "scripts/feedback-insights/migrate.ts",
        "scripts/feedback-insights/seed-total.ts",
        "scripts/feedback-insights/store-check.ts",
      ].sort(),
    );
  });

  it("a total-role pool is built only by insurance-total.ts, and no app file builds a pool", () => {
    for (const f of FILES) {
      for (const m of f.code.matchAll(/createRecordPool\(\s*"(\w+)"/g)) {
        const role = m[1];
        expect({ file: f.name, role, ok: (POOL_BUILDERS[role] ?? []).includes(f.name) }).toEqual({
          file: f.name,
          role,
          ok: true,
        });
      }
      if (f.name.startsWith("app/"))
        expect({ file: f.name, hit: /createRecordPool|RECORD_STORE_/.test(f.code) }).toEqual({
          file: f.name,
          hit: false,
        });
    }
  });

  it("no connection string or password is written in this unit's source files", () => {
    // The throwaway-database harness (scripts/rules-access/test-db.mjs) builds its URL from a
    // password made in the run, so the scan covers this unit and its commands.
    const own = FILES.filter(
      (f) =>
        f.name.startsWith("units/feedback-insights/") ||
        f.name.startsWith("scripts/feedback-insights/"),
    );
    expect(own.length).toBeGreaterThan(25);
    for (const f of own)
      expect({ file: f.name, hit: /postgres(ql)?:\/\/[^\s"'`]*:[^\s"'`@]+@/.test(f.code) }).toEqual(
        {
          file: f.name,
          hit: false,
        },
      );
  });
});
