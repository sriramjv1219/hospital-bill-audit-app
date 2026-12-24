// case-processing code-generation Step 1: the environment names, the process kinds and the
// credential refusal (ground rule "Secrets and environment names"; cicd-pipeline section 5). The
// connection strings are made-up test values for a server that does not exist.
import {
  CASE_PROCESSING_ENV_NAMES,
  JOB_DATABASE_URL_ENV,
  MIGRATION_DATABASE_URL_ENV,
  OPERATIONS_DATABASE_URL_ENV,
  readCaseProcessingConfig,
  readMigrationDatabaseUrl,
} from "@/units/case-processing/config";

const OPS = "postgres://cp_operations:x@db.invalid/app?sslmode=verify-full";
const JOB = "postgres://cp_job:x@db.invalid/app?sslmode=verify-full";
const MIG = "postgres://cp_migrate:x@db.invalid/app?sslmode=verify-full";

const reason = (result: { ok: boolean; error?: { reason: string } }) =>
  result.ok ? "OK" : result.error!.reason;

describe("case-processing configuration", () => {
  it("names every variable once, all with the CASE_PROCESSING_ prefix", () => {
    expect(new Set(CASE_PROCESSING_ENV_NAMES).size).toBe(CASE_PROCESSING_ENV_NAMES.length);
    expect(CASE_PROCESSING_ENV_NAMES.every((n) => n.startsWith("CASE_PROCESSING_"))).toBe(true);
  });

  it("is the app with the operations credential by default", () => {
    const result = readCaseProcessingConfig({ [OPERATIONS_DATABASE_URL_ENV]: OPS }, "launch");
    expect(result.ok && result.value.process).toBe("app");
    expect(result.ok && result.value.operationsDatabaseUrl).toBe(OPS);
    expect(result.ok && result.value.jobDatabaseUrl).toBeUndefined();
  });

  it("gives the worker both credentials, its release tag and its health port", () => {
    const result = readCaseProcessingConfig(
      {
        CASE_PROCESSING_PROCESS: "worker",
        [OPERATIONS_DATABASE_URL_ENV]: OPS,
        [JOB_DATABASE_URL_ENV]: JOB,
        CASE_PROCESSING_RELEASE: "v2026.12.24-1",
        CASE_PROCESSING_HEALTH_PORT: "8081",
        CASE_PROCESSING_MAX_CONCURRENT_JOBS: "3",
      },
      "launch",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      process: "worker",
      jobDatabaseUrl: JOB,
      release: "v2026.12.24-1",
      healthPort: 8081,
    });
    expect(result.value.settings.maxConcurrentJobs).toBe(3);
  });

  it("refuses the job credential in the app, naming the variable and never its value", () => {
    const result = readCaseProcessingConfig({ [JOB_DATABASE_URL_ENV]: JOB }, "launch");
    expect(reason(result)).toContain(JOB_DATABASE_URL_ENV);
    expect(reason(result)).not.toContain("cp_job:x");
  });

  it.each(["app", "worker"])("refuses the migration credential in the %s process", (kind) => {
    const result = readCaseProcessingConfig(
      { CASE_PROCESSING_PROCESS: kind, [MIGRATION_DATABASE_URL_ENV]: MIG },
      "launch",
    );
    expect(reason(result)).toContain(MIGRATION_DATABASE_URL_ENV);
  });

  it("refuses an unknown process kind, a bad release tag and a bad or misplaced health port", () => {
    expect(reason(readCaseProcessingConfig({ CASE_PROCESSING_PROCESS: "web" }, "test"))).toContain(
      "CASE_PROCESSING_PROCESS",
    );
    const worker = { CASE_PROCESSING_PROCESS: "worker" };
    expect(
      reason(readCaseProcessingConfig({ ...worker, CASE_PROCESSING_RELEASE: "a b" }, "test")),
    ).toContain("CASE_PROCESSING_RELEASE");
    expect(
      reason(readCaseProcessingConfig({ ...worker, CASE_PROCESSING_HEALTH_PORT: "80" }, "test")),
    ).toContain("CASE_PROCESSING_HEALTH_PORT");
    expect(
      reason(readCaseProcessingConfig({ CASE_PROCESSING_HEALTH_PORT: "8081" }, "test")),
    ).toContain("not needed by the app");
    expect(reason(readCaseProcessingConfig({ CASE_PROCESSING_RELEASE: "v1" }, "test"))).toContain(
      "not needed by the app",
    );
  });

  it("refuses a setting out of range and a time scale outside the test profile", () => {
    expect(readCaseProcessingConfig({ CASE_PROCESSING_WORKER_COUNT: "5" }, "test").ok).toBe(false);
    expect(readCaseProcessingConfig({ CASE_PROCESSING_TIME_SCALE: "0.1" }, "launch").ok).toBe(
      false,
    );
    const scaled = readCaseProcessingConfig({ CASE_PROCESSING_TIME_SCALE: "0.1" }, "test");
    expect(scaled.ok && scaled.value.settings.durations.lease).toBe(4_500);
  });

  it("gives the migration command only the migration credential", () => {
    expect(readMigrationDatabaseUrl({ [MIGRATION_DATABASE_URL_ENV]: MIG })).toEqual({
      ok: true,
      value: MIG,
    });
    expect(reason(readMigrationDatabaseUrl({}))).toContain(MIGRATION_DATABASE_URL_ENV);
    expect(
      reason(
        readMigrationDatabaseUrl({
          [MIGRATION_DATABASE_URL_ENV]: MIG,
          [OPERATIONS_DATABASE_URL_ENV]: OPS,
        }),
      ),
    ).toContain(OPERATIONS_DATABASE_URL_ENV);
  });
});
