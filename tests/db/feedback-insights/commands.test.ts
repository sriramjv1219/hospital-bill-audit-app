// Plan Step 22: the four feedback-insights commands against the throwaway database (Infra R-01,
// R-04, R-10). Each command takes its credential from the environment it is given; the test makes
// a password for this run only. No real data: the total is a made-up number.
import type { Pool } from "pg";
import { insuranceTotalCommand } from "@/scripts/feedback-insights/insurance-total";
import { MIGRATION_URL_ENV, migrateCommand } from "@/scripts/feedback-insights/migrate";
import { parseCount, seedTotalCommand } from "@/scripts/feedback-insights/seed-total";
import { EXPECTED_ROLE_SETTINGS, storeCheck } from "@/scripts/feedback-insights/store-check";
import {
  adminUrl,
  createRecordTestDatabase,
  describeDb,
  type RecordTestDatabase,
} from "./recordDbHarness";

jest.setTimeout(300_000);

let db: RecordTestDatabase;
let admin: Pool;

if (adminUrl()) {
  beforeAll(async () => {
    db = await createRecordTestDatabase();
    admin = db.admin();
  });
  afterAll(async () => {
    await db.drop();
  });
}

describe("seed-total arguments", () => {
  it("accepts a whole number of at least 0 only", () => {
    expect(parseCount(["--count", "0"])).toBe(0);
    expect(parseCount(["--count", "1234"])).toBe(1234);
    for (const args of [
      [],
      ["--count"],
      ["--count", "-1"],
      ["--count", "1.5"],
      ["--count", "01"],
    ]) {
      expect(() => parseCount(args)).toThrow("--count");
    }
  });
});

describeDb("the feedback-insights commands", () => {
  it("migrate applies every file to a fresh database, and nothing on a second run", async () => {
    const fresh = await createRecordTestDatabase({ migrate: false });
    try {
      const first = await migrateCommand({ [MIGRATION_URL_ENV]: fresh.url });
      expect(first).toMatch(
        /applied 4 \(0001_roles.sql, 0002_tables.sql, 0003_functions.sql, 0004_grants.sql\)/,
      );
      const second = await migrateCommand({ [MIGRATION_URL_ENV]: fresh.url });
      expect(second).toMatch(/applied 0 \(none\); already applied 4/);
    } finally {
      await fresh.drop();
    }
  });

  it("migrate refuses to run without its connection string", async () => {
    await expect(migrateCommand({})).rejects.toThrow(MIGRATION_URL_ENV);
  });

  it("seed-total sets the total as the owner, and insurance-total reads it with the total role", async () => {
    const migrator = await db.urlFor("hbc_rec_migrator");
    expect(await seedTotalCommand(["--count", "42"], { [MIGRATION_URL_ENV]: migrator })).toBe(
      "feedback-insights seed-total: set to 42",
    );
    const total = await db.urlFor("hbc_rec_total");
    expect(
      await insuranceTotalCommand({
        RECORD_STORE_TOTAL_DATABASE_URL: total,
        APP_BUILD_PROFILE: "test",
      }),
    ).toBe("feedback-insights insurance total: 42");
  });

  it("insurance-total refuses a plain connection outside the test profile", async () => {
    const total = await db.urlFor("hbc_rec_total");
    await expect(
      insuranceTotalCommand({
        RECORD_STORE_TOTAL_DATABASE_URL: total,
        APP_BUILD_PROFILE: "launch",
      }),
    ).rejects.toThrow("verify-full");
  });

  it("seed-total cannot be run with the total role's login", async () => {
    const total = await db.urlFor("hbc_rec_total");
    await expect(
      seedTotalCommand(["--count", "7"], { [MIGRATION_URL_ENV]: total }),
    ).rejects.toThrow();
  });

  it("store-check passes on a migrated store with offset 0", async () => {
    const migrator = await db.urlFor("hbc_rec_migrator");
    expect(await storeCheck({ [MIGRATION_URL_ENV]: migrator })).toEqual({
      clockOffsetSeconds: 0,
      problems: [],
    });
    expect(Object.values(EXPECTED_ROLE_SETTINGS).map((r) => r.connectionLimit)).toEqual([
      30, 10, 1, 4,
    ]);
  });

  it("store-check reports a non-zero offset and a changed role limit", async () => {
    const migrator = await db.urlFor("hbc_rec_migrator");
    await admin.query("UPDATE record_store.record_clock SET offset_seconds = 90");
    await admin.query("ALTER ROLE hbc_rec_reader CONNECTION LIMIT 11");
    try {
      const report = await storeCheck({ [MIGRATION_URL_ENV]: migrator });
      expect(report.clockOffsetSeconds).toBe(90);
      expect(report.problems).toEqual([
        "hbc_rec_reader: connection limit 11, expected 10",
        "record_clock offset is 90, expected 0",
      ]);
    } finally {
      await admin.query("UPDATE record_store.record_clock SET offset_seconds = 0");
      await admin.query("ALTER ROLE hbc_rec_reader CONNECTION LIMIT 10");
    }
  });
});
