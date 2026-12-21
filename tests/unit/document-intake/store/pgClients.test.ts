// The database pool and role clients, the migration wrapper and the arrival log (code-generation
// Steps 7, 9 and 13), checked without a database: pools connect lazily, the shared runner is
// replaced, and the arrival log runs against a pool that records its query.
import type { Pool } from "pg";
import {
  CONNECT_WAIT_MS,
  createIntakePool,
  INTAKE_POOL_SIZES,
  ROUTE_STATEMENT_MS,
  WORKER_STATEMENT_MS,
  type IntakePool,
} from "@/units/document-intake/store/pg/pool";
import { createWebDatabaseClient } from "@/units/document-intake/store/pg/webClient";
import { createWorkerDatabaseClient } from "@/units/document-intake/store/pg/workerClient";
import { PgArrivalLog } from "@/units/document-intake/store/pg/arrivals";
import { ARRIVAL_KEEP_MS, BURST_WINDOW_MS } from "@/units/document-intake/telemetry/burst";

jest.mock("@/contracts/server/store/migrate", () => ({
  readMigrations: jest.fn(() => [{ name: "0001_schema_and_grants.sql", sql: "", checksum: "x" }]),
  applyMigrations: jest.fn(async () => ({ applied: ["0001_schema_and_grants.sql"], skipped: [] })),
}));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const runner = require("@/contracts/server/store/migrate") as {
  readMigrations: jest.Mock;
  applyMigrations: jest.Mock;
};
import {
  applyIntakeMigrations,
  INTAKE_MIGRATION_PLAN,
  INTAKE_MIGRATIONS_DIR,
  readIntakeMigrations,
} from "@/units/document-intake/store/migrate";

const TLS = "postgres://di_web:synthetic@db.example.test:5432/hbc?sslmode=verify-full";
const PLAIN = "postgres://di_web:synthetic@127.0.0.1:5432/hbc";
const opened: IntakePool[] = [];
afterAll(async () => {
  await Promise.all(opened.map((p) => p.pool.end()));
});
function keep(r: ReturnType<typeof createIntakePool>): IntakePool {
  if (!r.ok) throw new Error(r.error.code);
  opened.push(r.value);
  return r.value;
}

describe("createIntakePool", () => {
  it("refuses a string that is not a URL, not PostgreSQL, or not verified TLS", () => {
    for (const s of [
      "not a url",
      "mysql://x@h/db?sslmode=verify-full",
      PLAIN,
      `${PLAIN}?sslmode=require`,
    ]) {
      const r = createIntakePool("web", { connectionString: s });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("sizes and times the web and worker pools", () => {
    const web = keep(createIntakePool("web", { connectionString: TLS }));
    const worker = keep(createIntakePool("worker", { connectionString: TLS }));
    const opts = (p: IntakePool) => (p.pool as Pool & { options: Record<string, unknown> }).options;
    expect(opts(web).max).toBe(INTAKE_POOL_SIZES.web);
    expect(opts(worker).max).toBe(INTAKE_POOL_SIZES.worker);
    expect(opts(web).query_timeout).toBe(ROUTE_STATEMENT_MS);
    expect(opts(worker).query_timeout).toBe(WORKER_STATEMENT_MS);
    expect(opts(web).connectionTimeoutMillis).toBe(CONNECT_WAIT_MS);
    expect(web.connectionString).toBe(TLS);
    // An idle-connection error is swallowed, not thrown.
    expect(() => web.pool.emit("error", new Error("idle gone"))).not.toThrow();
  });

  it("lets the throwaway test server connect without TLS, with a chosen size", () => {
    const p = keep(
      createIntakePool("web", { connectionString: PLAIN, allowPlainConnection: true, max: 2 }),
    );
    expect((p.pool as Pool & { options: { max: number } }).options.max).toBe(2);
  });

  it("parses instants as milliseconds and bigints as numbers", () => {
    const p = keep(createIntakePool("web", { connectionString: TLS }));
    const parsers = (
      p.pool as Pool & { options: { types: { getTypeParser(o: number): (v: string) => unknown } } }
    ).options.types;
    expect(parsers.getTypeParser(1184)("2026-01-01T00:00:00Z")).toBe(Date.UTC(2026, 0, 1));
    expect(parsers.getTypeParser(20)("42")).toBe(42);
    expect(parsers.getTypeParser(23)("7")).toBe(7);
  });
});

describe("role clients", () => {
  it("builds the web client only in the web process with a credential", () => {
    expect(createWebDatabaseClient({ process: "worker", databaseUrl: TLS }).ok).toBe(false);
    expect(createWebDatabaseClient({ process: "web", databaseUrl: undefined }).ok).toBe(false);
    const r = createWebDatabaseClient({ process: "web", databaseUrl: TLS });
    expect(r.ok && r.value.process).toBe("web");
    if (r.ok) opened.push(r.value);
  });

  it("builds the worker client only in the worker with a credential", () => {
    expect(createWorkerDatabaseClient({ process: "web", databaseUrl: TLS }).ok).toBe(false);
    expect(createWorkerDatabaseClient({ process: "worker", databaseUrl: undefined }).ok).toBe(
      false,
    );
    const r = createWorkerDatabaseClient(
      { process: "worker", databaseUrl: PLAIN },
      { allowPlainConnection: true },
    );
    expect(r.ok && r.value.process).toBe("worker");
    if (r.ok) opened.push(r.value);
  });
});

describe("migration wrapper", () => {
  it("reads and applies through the shared runner with the unit's plan", async () => {
    expect(INTAKE_MIGRATIONS_DIR.endsWith("migrations/document-intake")).toBe(true);
    const files = readIntakeMigrations();
    expect(runner.readMigrations).toHaveBeenCalledWith(
      INTAKE_MIGRATIONS_DIR,
      INTAKE_MIGRATION_PLAN,
    );
    await applyIntakeMigrations("postgres://m@h/db", files);
    expect(runner.applyMigrations).toHaveBeenCalledWith(
      "postgres://m@h/db",
      INTAKE_MIGRATION_PLAN,
      files,
    );
    expect(INTAKE_MIGRATION_PLAN).toMatchObject({ ownerRole: "di_owner", firstFileAsLogin: false });
  });
});

describe("PgArrivalLog", () => {
  it("counts the other arrivals in the window, passing the window and keep times", async () => {
    const query = jest.fn(async () => ({ rows: [{ n: 4 }] }));
    const log = new PgArrivalLog({
      process: "worker",
      connectionString: TLS,
      pool: { query } as unknown as Pool,
    });
    expect(await log.arrive()).toBe(4);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("completion_arrival"), [
      BURST_WINDOW_MS,
      ARRIVAL_KEEP_MS,
    ]);
  });

  it("passes a database failure to the caller", async () => {
    const query = jest.fn(async () => {
      throw new Error("connection lost");
    });
    const log = new PgArrivalLog({
      process: "worker",
      connectionString: TLS,
      pool: { query } as unknown as Pool,
    });
    await expect(log.arrive()).rejects.toThrow("connection lost");
  });
});
