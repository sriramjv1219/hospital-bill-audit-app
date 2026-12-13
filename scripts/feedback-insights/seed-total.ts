// Seeds the Insurance Check total after a store loss (feedback-insights reliability design
// section 6; Infra R-10). A one-off owner task, run by the migration step with the migration
// owner's login, never from the builder's machine:
//   RECORD_STORE_MIGRATION_DATABASE_URL=... npm run feedback-insights:seed-total -- --count <n>
import { Pool } from "pg";
import { MIGRATION_URL_ENV } from "./migrate";

/** The count from `--count <n>`: a whole number, at least 0. */
export function parseCount(args: readonly string[]): number {
  const at = args.indexOf("--count");
  const raw = at >= 0 ? args[at + 1] : undefined;
  if (raw === undefined || !/^(0|[1-9]\d{0,14})$/.test(raw)) {
    throw new Error("seed-total: give --count <n>, a whole number of at least 0");
  }
  return Number(raw);
}

/** Sets the total as the owner; answers the line the command prints. */
export async function seedTotalCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const count = parseCount(args);
  const url = env[MIGRATION_URL_ENV];
  if (!url) throw new Error(`seed-total: set ${MIGRATION_URL_ENV} (from the secret store)`);
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // The migrator reaches the owner only through SET ROLE (Q9).
      await client.query("SET LOCAL ROLE hbc_rec_owner");
      await client.query("SELECT record_store.set_insurance_total($1)", [count]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return `feedback-insights seed-total: set to ${count}`;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  seedTotalCommand(process.argv.slice(2))
    .then((line) => console.log(line))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "failed");
      process.exitCode = 1;
    });
}
