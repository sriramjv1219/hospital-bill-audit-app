// Writes, or with --check compares, each owner schema's committed first migration from the
// owner-schema template (code-generation Step 12; security-design section 3). Run with
//   npx tsx --conditions=react-server --import ./scripts/lib/server-only-hook.mjs \
//     scripts/session-privacy/owner-migration.ts [--check]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ownerSchemaMigrationSql } from "@/contracts/server/store/ownerSchemaTemplate";

/** Each owner schema on the session server and its migration folder. */
export const OWNER_SCHEMAS = [
  { schema: "session_feedback_insights", dir: "migrations/session-feedback-insights" },
] as const;

/** The committed file of one owner schema. */
export function ownerMigrationFile(dir: string): string {
  return path.join(process.cwd(), dir, "0001_owner_schema.sql");
}

/** Writes every file, or answers the ones that differ from the template when `check` is set. */
export function ownerMigrations(check: boolean): string[] {
  const differing: string[] = [];
  for (const { schema, dir } of OWNER_SCHEMAS) {
    const file = ownerMigrationFile(dir);
    const sql = ownerSchemaMigrationSql(schema);
    if (check) {
      let committed = "";
      try {
        committed = readFileSync(file, "utf8");
      } catch {
        committed = "";
      }
      if (committed !== sql) differing.push(path.relative(process.cwd(), file));
    } else {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, sql, "utf8");
    }
  }
  return differing;
}

if (require.main === module) {
  const check = process.argv.includes("--check");
  const differing = ownerMigrations(check);
  if (differing.length > 0) {
    console.error(`owner migrations differ from the template: ${differing.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log(check ? "owner migrations match the template" : "owner migrations written");
  }
}
