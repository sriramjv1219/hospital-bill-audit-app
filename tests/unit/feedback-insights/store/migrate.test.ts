// feedback-insights (founder decision after Group 1): the record-store migration runner with a mocked
// `pg` driver — file numbering, the checksum refusal before anything runs, the order of statements in
// each file's transaction, roll-back on failure, and skipping applied files. No database.
const client = { query: jest.fn(), release: jest.fn() };
const pool = { connect: jest.fn(async () => client), end: jest.fn() };
jest.mock("pg", () => ({ Pool: jest.fn(() => pool) }));

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyRecordMigrations,
  readRecordMigrations,
  type RecordMigrationFile,
} from "@/units/feedback-insights/store/migrate";

const URL = "postgres://admin@127.0.0.1:5432/records_test";

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-rec-migrations-"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql);
  return dir;
}

function migration(
  id: number,
  name: string,
  checksum = String(id).repeat(64).slice(0, 64),
): RecordMigrationFile {
  return { id, name, sql: `-- ${name}`, checksum };
}

const FILES = [
  migration(1, "0001_roles.sql", "a".repeat(64)),
  migration(2, "0002_tables.sql", "b".repeat(64)),
];

/** Answers the runner's queries: whether the table exists and which files are recorded. */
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

beforeEach(() => jest.clearAllMocks());

describe("readRecordMigrations", () => {
  it("reads the real folder in order, starting with the roles file, each with a SHA-256 checksum", () => {
    const files = readRecordMigrations();
    expect(files.map((f) => f.name)).toEqual([
      "0001_roles.sql",
      "0002_tables.sql",
      "0003_functions.sql",
      "0004_grants.sql",
    ]);
    for (const f of files) expect(f.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores other files, refuses a gap in the numbers and a first file that is not the roles file", () => {
    const ok = folder({
      "0001_roles.sql": "select 1;",
      "README.md": "x",
      "0002_more.sql": "select 2;",
    });
    const gap = folder({ "0001_roles.sql": "select 1;", "0003_skip.sql": "select 3;" });
    const wrongFirst = folder({ "0001_tables.sql": "select 1;" });
    const empty = folder({});
    try {
      expect(readRecordMigrations(ok).map((f) => f.name)).toEqual([
        "0001_roles.sql",
        "0002_more.sql",
      ]);
      expect(() => readRecordMigrations(gap)).toThrow(/1, 2, 3 in order/);
      expect(() => readRecordMigrations(wrongFirst)).toThrow(/must be 0001_roles.sql/);
      expect(() => readRecordMigrations(empty)).toThrow(/must be 0001_roles.sql/);
    } finally {
      for (const dir of [ok, gap, wrongFirst, empty]) rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("applyRecordMigrations", () => {
  it("applies every file on a new database: roles as the login, the rest as the owner, each in its own transaction", async () => {
    database(undefined);
    expect(await applyRecordMigrations(URL, FILES)).toEqual({
      applied: ["0001_roles.sql", "0002_tables.sql"],
      alreadyApplied: [],
    });
    expect(statements()).toEqual([
      "SELECT to_regclass('record_store.record_migrations') IS NOT NULL AS present",
      "BEGIN",
      "-- 0001_roles.sql",
      "SET LOCAL ROLE hbc_rec_owner",
      "CREATE TABLE IF NOT EXISTS record_store.record_migrations (",
      "INSERT INTO record_store.record_migrations (id, name, checksum) VALUES ($1, $2, $3)",
      "COMMIT",
      "BEGIN",
      "SET LOCAL ROLE hbc_rec_owner",
      "-- 0002_tables.sql",
      "INSERT INTO record_store.record_migrations (id, name, checksum) VALUES ($1, $2, $3)",
      "COMMIT",
    ]);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("INSERT"), [
      2,
      "0002_tables.sql",
      "b".repeat(64),
    ]);
    expect(client.release).toHaveBeenCalled();
    expect(pool.end).toHaveBeenCalled();
  });

  it("skips files already applied with the same checksum", async () => {
    database([{ id: 1, checksum: "a".repeat(64) }]);
    expect(await applyRecordMigrations(URL, FILES)).toEqual({
      applied: ["0002_tables.sql"],
      alreadyApplied: ["0001_roles.sql"],
    });
    expect(statements().filter((s) => s === "-- 0001_roles.sql")).toHaveLength(0);
  });

  it("refuses a file whose checksum changed after it was applied, before anything runs", async () => {
    database([
      { id: 1, checksum: "a".repeat(64) },
      { id: 2, checksum: "c".repeat(64) },
    ]);
    await expect(applyRecordMigrations(URL, FILES)).rejects.toThrow(
      /0002_tables.sql changed after it was applied/,
    );
    expect(statements()).not.toContain("BEGIN");
    expect(client.release).toHaveBeenCalled();
    expect(pool.end).toHaveBeenCalled();
  });

  it("rolls a failing file back, stops, and still closes the pool", async () => {
    database(undefined, "-- 0002_tables.sql");
    await expect(applyRecordMigrations(URL, FILES)).rejects.toThrow("migration failed");
    expect(statements().slice(-2)).toEqual(["-- 0002_tables.sql", "ROLLBACK"]);
    expect(pool.end).toHaveBeenCalled();
  });
});
