// The post-deploy record-store check (feedback-insights cicd-pipeline; Infra R-01). Run by the
// migration step with the migration owner's login after every migration: the store's clock offset
// must be 0, and each role must keep its time limit and connection limit. Any difference fails the
// step. The credential comes from the environment, never from a file:
//   RECORD_STORE_MIGRATION_DATABASE_URL=... npm run feedback-insights:store-check
import { Pool } from "pg";
import { MIGRATION_URL_ENV } from "./migrate";

/** What each login must keep (0001_roles.sql; Infrastructure Design limits 30 / 10 / 1 / 4). */
export const EXPECTED_ROLE_SETTINGS = Object.freeze({
  hbc_rec_writer: { connectionLimit: 30, statementTimeout: "4s" },
  hbc_rec_reader: { connectionLimit: 10, statementTimeout: "15s" },
  hbc_rec_total: { connectionLimit: 1, statementTimeout: "4s" },
  hbc_rec_deletion: { connectionLimit: 4, statementTimeout: "4s" },
});
const IDLE_IN_TRANSACTION = "30s";

/** What the check found. */
export interface StoreCheckReport {
  readonly clockOffsetSeconds: number | null;
  readonly problems: string[];
}

/** Reads the offset and the role settings; answers every difference found. */
export async function storeCheck(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<StoreCheckReport> {
  const url = env[MIGRATION_URL_ENV];
  if (!url) throw new Error(`store-check: set ${MIGRATION_URL_ENV} (from the secret store)`);
  const pool = new Pool({ connectionString: url, max: 1 });
  const problems: string[] = [];
  try {
    const client = await pool.connect();
    let clockOffsetSeconds: number | null = null;
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL ROLE hbc_rec_owner");
      const clock = await client.query<{ offset_seconds: number }>(
        "SELECT offset_seconds FROM record_store.record_clock",
      );
      await client.query("COMMIT");
      clockOffsetSeconds = clock.rows.length === 1 ? Number(clock.rows[0].offset_seconds) : null;
      const roles = await client.query<{
        rolname: string;
        rolconnlimit: number;
        setconfig: string[] | null;
      }>(
        `SELECT r.rolname, r.rolconnlimit, s.setconfig
         FROM pg_roles r
         LEFT JOIN pg_db_role_setting s ON s.setrole = r.oid AND s.setdatabase = 0
         WHERE r.rolname = ANY($1::text[])`,
        [Object.keys(EXPECTED_ROLE_SETTINGS)],
      );
      const found = new Map(roles.rows.map((r) => [r.rolname, r]));
      for (const [login, expected] of Object.entries(EXPECTED_ROLE_SETTINGS)) {
        const row = found.get(login);
        if (!row) {
          problems.push(`${login}: missing`);
          continue;
        }
        const config = new Set(row.setconfig ?? []);
        if (row.rolconnlimit !== expected.connectionLimit) {
          problems.push(
            `${login}: connection limit ${row.rolconnlimit}, expected ${expected.connectionLimit}`,
          );
        }
        if (!config.has(`statement_timeout=${expected.statementTimeout}`)) {
          problems.push(`${login}: statement_timeout is not ${expected.statementTimeout}`);
        }
        if (!config.has(`idle_in_transaction_session_timeout=${IDLE_IN_TRANSACTION}`)) {
          problems.push(
            `${login}: idle_in_transaction_session_timeout is not ${IDLE_IN_TRANSACTION}`,
          );
        }
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    if (clockOffsetSeconds !== 0)
      problems.push(`record_clock offset is ${clockOffsetSeconds}, expected 0`);
    return { clockOffsetSeconds, problems };
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  storeCheck()
    .then((report) => {
      for (const problem of report.problems) console.error(`store-check: ${problem}`);
      if (report.problems.length > 0) process.exitCode = 1;
      else console.log("feedback-insights store-check: clock offset 0; every role's limits as set");
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "failed");
      process.exitCode = 1;
    });
}
