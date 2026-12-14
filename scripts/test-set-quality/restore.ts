// Runs steps 2 to 6 of the test-set restore checklist (test-set-quality reliability-design section
// 8; code-generation Step 34) after a person has closed the store (TEST_SET_STORE_CLOSED=1 on every
// process) and restored the backups (step 1). Step 7, opening the store again, also stays by hand.
// Synthetic stores only until hosting is chosen. Credentials come from the environment (the
// platform's secret store), never from a file:
//   TEST_SET_APP_DATABASE_URL=... TEST_SET_JOB_DATABASE_URL=... \
//   TEST_SET_S3_ENDPOINT=... TEST_SET_S3_REGION=... TEST_SET_PAGES_BUCKET=... TEST_SET_WORKING_BUCKET=... \
//   TEST_SET_FILE_JOB_ACCESS_KEY_ID=... TEST_SET_FILE_JOB_SECRET_ACCESS_KEY=... \
//   npm run test-set-quality:restore -- --backup-at 2026-12-01T02:00:00Z --access-log ./access-log.jsonl
import { readFileSync } from "node:fs";
import { systemClock } from "@/units/test-set-quality/boundary";
import { DATABASE_URL_ENV, fileCredentialEnv } from "@/units/test-set-quality/config";
import { createJobObjectStore } from "@/units/test-set-quality/files/s3/jobClient";
import { restoreTestSet, type RestoreReport } from "@/units/test-set-quality/restore/restore";
import { createTestSetPool } from "@/units/test-set-quality/store/pg/pool";
import { PgTestSetStore } from "@/units/test-set-quality/store/pg/pgStore";

type Env = Readonly<Record<string, string | undefined>>;

/** The command line: `--backup-at <ISO time>` and `--access-log <JSON lines file>`. */
export function parseRestoreArgs(argv: readonly string[]): {
  readonly backupAt: string;
  readonly accessLog: string;
} {
  const value = (flag: string) => {
    const at = argv.indexOf(flag);
    const found = at >= 0 ? argv[at + 1] : undefined;
    if (!found) throw new Error(`restore: ${flag} is required`);
    return found;
  };
  const backupAt = value("--backup-at");
  if (Number.isNaN(Date.parse(backupAt))) throw new Error("restore: --backup-at is not a time");
  return { backupAt: new Date(backupAt).toISOString(), accessLog: value("--access-log") };
}

/** The access-log copy as JSON lines; a line that is not JSON is passed on and skipped. */
export function readAccessLogLines(text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      try {
        return JSON.parse(line) as unknown;
      } catch {
        return line;
      }
    });
}

/** The line the command prints: counts only. */
export function reportLine(report: RestoreReport): string {
  return (
    `test-set-quality restore: withdrawals re-applied ${report.withdrawalsReapplied}, ` +
    `deletions re-applied ${report.deletionsReapplied}, withdrawals from the access log ` +
    `${report.withdrawalsFromAccessLog}, lost in restore ${report.lostInRestore}, returned to ` +
    `the check ${report.returnedToCheck}, objects deleted ${report.objectsDeleted}`
  );
}

/** Builds the store and file area from the environment and runs the restore. */
export async function restoreCommand(argv: readonly string[], env: Env = process.env) {
  if (env.TEST_SET_STORE_CLOSED !== "1") {
    throw new Error("restore: close the store first (TEST_SET_STORE_CLOSED=1, checklist step 1)");
  }
  const args = parseRestoreArgs(argv);
  const pool = (role: "app" | "job") => {
    const url = env[DATABASE_URL_ENV[role]];
    if (!url) throw new Error(`restore: set ${DATABASE_URL_ENV[role]} (from the secret store)`);
    const made = createTestSetPool(role, { connectionString: url });
    if (!made.ok) throw new Error(`restore: ${made.error.reason}`);
    return made.value;
  };
  const credential = fileCredentialEnv("job");
  const files = createJobObjectStore({
    s3: {
      endpoint: env.TEST_SET_S3_ENDPOINT ?? "",
      region: env.TEST_SET_S3_REGION ?? "",
      pagesBucket: env.TEST_SET_PAGES_BUCKET ?? "",
      workingBucket: env.TEST_SET_WORKING_BUCKET ?? "",
    },
    fileCredentials: {
      job: {
        accessKeyId: env[credential.id] ?? "",
        secretAccessKey: env[credential.secret] ?? "",
      },
    },
  });
  if (!files.ok) throw new Error(`restore: ${files.error.reason}`);
  const store = new PgTestSetStore({ app: pool("app"), job: pool("job") });
  try {
    const report = await restoreTestSet(
      { store, files: files.value, clock: systemClock },
      {
        backupAt: args.backupAt,
        accessLogLines: readAccessLogLines(readFileSync(args.accessLog, "utf8")),
      },
    );
    if (!report.ok) throw new Error(`restore: ${report.error.code}`);
    return reportLine(report.value);
  } finally {
    await store.close();
  }
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
if (require.main === module) {
  restoreCommand(process.argv.slice(2))
    .then((line) => console.log(line))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "failed");
      process.exitCode = 1;
    });
}
