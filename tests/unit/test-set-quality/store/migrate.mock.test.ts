// Founder decision after Group 1 (Group 2 item 3): the test-set migration runner with a mocked `pg`
// driver: file numbering, the checksum refusal before anything runs, the order of statements in
// each file's transaction (0001 as the login, later files as hbc_ts_owner), roll-back on failure,
// and skipping applied files. No database.
const client = { query: jest.fn(), release: jest.fn() };
const pool = { connect: jest.fn(async () => client), end: jest.fn() };
jest.mock("pg", () => ({ Pool: jest.fn(() => pool) }));

import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyTestSetMigrations,
  readTestSetMigrations,
  type TestSetMigrationFile,
} from "@/units/test-set-quality/store/migrate";

const URL = "postgres://admin@127.0.0.1:5432/test_set_test";

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-ts-migrations-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql);
  return dir;
}

const migration = (id: number, name: string, checksum: string): TestSetMigrationFile => ({
  id,
  name,
  sql: `-- ${name}`,
  checksum,
});

const FILES = [
  migration(1, "0001_roles.sql", "a".repeat(64)),
  migration(2, "0002_register_and_labels.sql", "b".repeat(64)),
  migration(3, "0003_withdrawal_sink_exports.sql", "c".repeat(64)),
];

function database(recorded: { id: number; checksum: string }[] | undefined, failOn?: string) {
  client.query.mockImplementation(async (text: string) => {
    if (failOn && text === failOn) throw new Error("migration failed");
    if (text.startsWith("SELECT to_regclass"))
      return { rows: [{ present: recorded !== undefined }] };
    if (text.startsWith("SELECT id, checksum")) return { rows: recorded ?? [] };
    return { rows: [] };
  });
}

const statements = () => client.query.mock.calls.map((c) => String(c[0]).split("\n")[0]);

beforeEach(() => {
  client.query.mockReset();
  client.release.mockReset();
  pool.end.mockReset();
});

describe("readTestSetMigrations", () => {
  it("reads the shipped files in order, 0001_roles.sql first", () => {
    const files = readTestSetMigrations();
    expect(files.map((f) => f.name)).toEqual([
      "0001_roles.sql",
      "0002_register_and_labels.sql",
      "0003_withdrawal_sink_exports.sql",
      "0004_runs_promotions_exports.sql",
      "0005_label_drafts.sql",
    ]);
    expect(files.every((f) => /^[0-9a-f]{64}$/.test(f.checksum))).toBe(true);
  });

  it("refuses a gap in the numbers and a first file that is not 0001_roles.sql", () => {
    expect(() =>
      readTestSetMigrations(folder({ "0001_roles.sql": "--", "0003_x.sql": "--" })),
    ).toThrow(/1, 2, 3/);
    expect(() => readTestSetMigrations(folder({ "0001_other.sql": "--" }))).toThrow(/0001_roles/);
    expect(() => readTestSetMigrations(folder({ "notes.txt": "x" }))).toThrow(/0001_roles/);
  });
});

describe("applyTestSetMigrations", () => {
  it("applies every file on an empty database: 0001 as the login, later files as the owner", async () => {
    database(undefined);
    const report = await applyTestSetMigrations(URL, FILES);
    expect(report).toEqual({ applied: FILES.map((f) => f.name), alreadyApplied: [] });
    expect(statements()).toEqual([
      "SELECT to_regclass('test_set.ts_schema_migrations') IS NOT NULL AS present",
      "BEGIN",
      "-- 0001_roles.sql",
      "SET LOCAL ROLE hbc_ts_owner",
      "CREATE TABLE IF NOT EXISTS test_set.ts_schema_migrations (",
      "INSERT INTO test_set.ts_schema_migrations (id, name, checksum) VALUES ($1, $2, $3)",
      "COMMIT",
      "BEGIN",
      "SET LOCAL ROLE hbc_ts_owner",
      "-- 0002_register_and_labels.sql",
      "INSERT INTO test_set.ts_schema_migrations (id, name, checksum) VALUES ($1, $2, $3)",
      "COMMIT",
      "BEGIN",
      "SET LOCAL ROLE hbc_ts_owner",
      "-- 0003_withdrawal_sink_exports.sql",
      "INSERT INTO test_set.ts_schema_migrations (id, name, checksum) VALUES ($1, $2, $3)",
      "COMMIT",
    ]);
    expect(client.release).toHaveBeenCalled();
    expect(pool.end).toHaveBeenCalled();
  });

  it("skips files already applied", async () => {
    database([
      { id: 1, checksum: "a".repeat(64) },
      { id: 2, checksum: "b".repeat(64) },
    ]);
    const report = await applyTestSetMigrations(URL, FILES);
    expect(report).toEqual({
      applied: ["0003_withdrawal_sink_exports.sql"],
      alreadyApplied: ["0001_roles.sql", "0002_register_and_labels.sql"],
    });
  });

  it("refuses a changed file before running anything", async () => {
    database([{ id: 1, checksum: "f".repeat(64) }]);
    await expect(applyTestSetMigrations(URL, FILES)).rejects.toThrow(
      /changed after it was applied/,
    );
    expect(statements()).not.toContain("BEGIN");
    expect(pool.end).toHaveBeenCalled();
  });

  it("rolls a failing file back whole and stops", async () => {
    database([{ id: 1, checksum: "a".repeat(64) }], "-- 0002_register_and_labels.sql");
    await expect(applyTestSetMigrations(URL, FILES)).rejects.toThrow("migration failed");
    expect(statements().slice(-2)).toEqual(["-- 0002_register_and_labels.sql", "ROLLBACK"]);
    expect(statements()).not.toContain("-- 0003_withdrawal_sink_exports.sql");
  });
});
