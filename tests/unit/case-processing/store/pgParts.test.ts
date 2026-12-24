// case-processing code-generation Steps 11 and 13: the parts of the PostgreSQL store that run without
// a database: row mapping, the pool and role-client refusals, the rate-count statement's parameters
// and the migration plan. The statements themselves run against PostgreSQL in tests/db/case-processing.
// Synthetic IDs only.
import type { PoolClient } from "pg";
import type { JobId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import {
  PROCESSING_MIGRATION_PLAN,
  readProcessingMigrations,
} from "@/units/case-processing/store/migrate";
import { createJobClient } from "@/units/case-processing/store/pg/jobClient";
import { createOperationsClient } from "@/units/case-processing/store/pg/operationsClient";
import {
  createProcessingPool,
  JOB_POOL_SIZE,
  OPERATIONS_POOL_SIZES,
} from "@/units/case-processing/store/pg/pool";
import { RATE_COUNT_UPSERT, upsertRateCount } from "@/units/case-processing/store/pg/rateCount";
import {
  JOB_COLUMNS,
  JOB_SELECT,
  jobFromRow,
  jobInsert,
  jobSet,
  SESSION_SELECT,
  sessionFromRow,
  sessionInsert,
  sessionSet,
} from "@/units/case-processing/store/pg/rows";
import { PROCESSING_JOB_FIELDS } from "@/units/case-processing/model/records";
import { jobRecord, processingRecord, sessionIdOf } from "./fixtures";

const TLS = "postgresql://u:p@db.example.test:5432/app?sslmode=verify-full";
const ended: Promise<void>[] = [];
afterAll(async () => {
  await Promise.all(ended);
});

describe("row mapping", () => {
  it("names a column for every job field and selects each once", () => {
    expect(Object.keys(JOB_COLUMNS).sort()).toEqual([...PROCESSING_JOB_FIELDS].sort());
    expect(new Set(JOB_SELECT.split(", ")).size).toBe(PROCESSING_JOB_FIELDS.length);
    expect(SESSION_SELECT.split(", ")).toContain("idle_ms");
  });

  it("inserts only the fields a record has, with instants as dates and steps as jsonb", () => {
    const now = 1_700_000_000_000;
    const job = jobRecord(sessionIdOf(), { queuedAt: now });
    const parts = jobInsert(job);
    const columns = parts.columns.split(", ");
    expect(columns).toContain("queued_at");
    expect(columns).not.toContain("started_at");
    expect(parts.values[columns.indexOf("queued_at")]).toEqual(new Date(now));
    expect(JSON.parse(parts.values[columns.indexOf("steps")] as string)).toEqual(job.steps);
    expect(parts.placeholders.split(", ")[columns.indexOf("steps")]).toMatch(/::jsonb$/);
    const session = sessionInsert(processingRecord(job.sessionId, now));
    expect(session.columns.split(", ")).toEqual(
      expect.arrayContaining(["session_id", "revision", "created_at", "idle_ms"]),
    );
  });

  it("reads a row back as the same record, leaving null columns out", () => {
    const sessionId = sessionIdOf();
    const job = jobRecord(sessionId, { queuedAt: 1_000, leaseToken: 3, checkRunId: undefined });
    const row: Record<string, unknown> = {};
    for (const [field, [column]] of Object.entries(JOB_COLUMNS)) {
      row[column] = (job as unknown as Record<string, unknown>)[field] ?? null;
    }
    row.lease_token = "3"; // bigint as text, as some drivers answer it
    expect(jobFromRow(row)).toEqual(job);
    const record = sessionFromRow({
      session_id: sessionId,
      rule_library_version: null,
      rules_from_fallback: false,
      photo_pages_seen: true,
      revision: 4,
      first_look_ready_at: null,
      report_ready_at: null,
      created_at: 5,
      idle_since: null,
      idle_ms: 0,
    });
    expect(record).toEqual({
      sessionId,
      rulesFromFallback: false,
      photoPagesSeen: true,
      revision: 4,
      createdAt: 5,
      idleMs: 0,
    });
  });

  it("numbers a patch's parameters from the first one given, and clears with null", () => {
    const parts = jobSet({ failedPages: 2, leaseHolder: null, steps: [] }, 3);
    expect(parts.set).toEqual(["failed_pages = $3", "lease_holder = $4", "steps = $5::jsonb"]);
    expect(parts.values).toEqual([2, null, "[]"]);
    expect(sessionSet({ idleSince: 10, idleMs: undefined }, 2)).toEqual({
      set: ["idle_since = $2"],
      values: [new Date(10)],
    });
    expect(() => jobSet({ nope: 1 } as never, 1)).toThrow(/unknown field/);
  });
});

describe("pools and role clients (NFR7.1, NFR7.2)", () => {
  const made = (result: ReturnType<typeof createProcessingPool>) => {
    if (result.ok) ended.push(result.value.pool.end());
    return result.ok ? "OK" : result.error.code;
  };

  it("refuses a plain connection string unless the test harness allows it", () => {
    expect(
      made(
        createProcessingPool("cp_job", {
          connectionString: TLS.replace("verify-full", "require"),
          max: 1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(made(createProcessingPool("cp_job", { connectionString: TLS, max: 1 }))).toBe("OK");
    expect(
      made(
        createProcessingPool("cp_job", {
          connectionString: "postgresql://u:p@localhost/app",
          max: 1,
          allowPlainConnection: true,
        }),
      ),
    ).toBe("OK");
  });

  it("refuses a string that is not a PostgreSQL URL and a pool size outside 1 to 6", () => {
    expect(made(createProcessingPool("cp_job", { connectionString: "::", max: 1 }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      made(
        createProcessingPool("cp_job", {
          connectionString: "https://x/y?sslmode=verify-full",
          max: 1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(made(createProcessingPool("cp_job", { connectionString: TLS, max: 0 }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      made(createProcessingPool("cp_job", { connectionString: TLS, max: JOB_POOL_SIZE + 1 })),
    ).toBe("VALIDATION_FAILED");
  });

  it("sizes cp_operations by process kind and builds cp_job in the worker only", () => {
    const app = createOperationsClient({ process: "app", operationsDatabaseUrl: TLS });
    const worker = createOperationsClient({ process: "worker", operationsDatabaseUrl: TLS });
    const job = createJobClient({ process: "worker", jobDatabaseUrl: TLS });
    for (const r of [app, worker, job]) if (r.ok) ended.push(r.value.pool.end());
    expect(app.ok && app.value.pool.options.max).toBe(OPERATIONS_POOL_SIZES.app);
    expect(worker.ok && worker.value.pool.options.max).toBe(OPERATIONS_POOL_SIZES.worker);
    expect(job.ok && [job.value.role, job.value.pool.options.max]).toEqual([
      "cp_job",
      JOB_POOL_SIZE,
    ]);
    expect(createJobClient({ process: "app", jobDatabaseUrl: TLS }).ok).toBe(false);
    expect(createJobClient({ process: "worker" }).ok).toBe(false);
    expect(createOperationsClient({ process: "worker" }).ok).toBe(false);
  });
});

describe("the rate count statement", () => {
  it("passes the window as seconds and never puts a value in the statement text", async () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const client = {
      query: async (sql: string, values: unknown[]) => {
        calls.push({ sql, values });
        return { rows: [{ count: "7" }] };
      },
    } as unknown as PoolClient;
    const sessionId = sessionIdOf();
    expect(await upsertRateCount(client, sessionId, "start", 60_000)).toBe(7);
    expect(calls).toEqual([{ sql: RATE_COUNT_UPSERT, values: [sessionId, "start", 60] }]);
    expect(RATE_COUNT_UPSERT).toMatch(/make_interval\(secs => \$3\)/);
    expect(RATE_COUNT_UPSERT).not.toContain(sessionId);
  });
});

describe("the migration plan (CN-CP7)", () => {
  it("reads 0001 first, runs it as the cp_migrate login and keeps its own migrations table", () => {
    const migrations = readProcessingMigrations();
    expect(migrations[0]?.name).toBe("0001_tables_roles_grants.sql");
    expect(migrations[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(PROCESSING_MIGRATION_PLAN).toMatchObject({
      table: "case_processing.cp_schema_migrations",
      ownerRole: "cp_owner",
      firstFileAsLogin: true,
      readAsOwner: true,
    });
  });

  it("sets no password and names no other unit's schema in any migration", () => {
    for (const migration of readProcessingMigrations()) {
      expect(migration.sql).not.toMatch(/PASSWORD\s+'/i);
      expect(migration.sql).not.toMatch(/document_intake|bill_analysis|rules_access/);
    }
    expect(newId("JobId") as JobId).toMatch(/^job_/);
  });
});
