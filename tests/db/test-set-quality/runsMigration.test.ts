// Step 45 (database job, Bolt 26): migration 0004. One pending promotion per check (a partial
// unique index); a promotion record changes once, from pending, and only in its status; an
// accuracy export never changes; the Bolt 26 rows of the role matrix (security-design sections 1
// and 8); the parts helpers. Synthetic data only.
import type { Pool } from "pg";
import { createTsTestDatabase, describeDb, sqlState, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const RUN = "arn_SyntheticRun0000000001";
const STAFF = "stf_AAAAAAAAAAAAAAAAAAAAAA";
const NOW = "2026-12-13T10:00:00Z";
const P1 = "prm_SyntheticPromotion0001";
const P2 = "prm_SyntheticPromotion0002";
const P3 = "prm_SyntheticPromotion0003";

const INSERT_RUN = `INSERT INTO test_set.ts_accuracy_run (accuracy_run_id, run_id, file_sha256, ran_at,
  reader_name, reader_version, prompt_or_model_version, rule_library_version,
  reference_data_versions, service_approved, per_bill, line_accuracy_pdf, line_accuracy_photo,
  per_check, coverage, imported_by, imported_at)
  VALUES ($1, $2, repeat('a', 64), $3, 'r', '1', 'p', '5.2026-12-01', '{}', true, '[]', 0.97, 0.91,
  '[]', '{}', $4, $3)`;
const INSERT_PROMOTION = `INSERT INTO test_set.ts_promotion_record (promotion_id, check_id,
  accuracy_run_id, rule_library_version, real_bills_in_run, check_class, target, bills_with_error,
  bills_without, measured_precision, status, promoted_by, requested_at)
  VALUES ($1, $2, $3, '5.2026-12-01', 1, 'likely-error', 0.9, 10, 30, 0.9, 'pending', $4, $5)`;
const INSERT_EXPORT = `INSERT INTO test_set.ts_accuracy_export (export_id, test_bill_ids, sha256,
  exported_by, exported_at) VALUES ($1, '["tbl_AAAAAAAAAAAAAAAAAAAAAA"]', repeat('b', 64), $2, $3)`;

describeDb("migration 0004: runs, promotions and exports (Bolt 26)", () => {
  let db: TsTestDatabase;
  let app: Pool;
  let job: Pool;
  let exporter: Pool;
  let render: Pool;
  beforeAll(async () => {
    db = await createTsTestDatabase();
    app = await db.as("hbc_ts_app");
    job = await db.as("hbc_ts_job");
    exporter = await db.as("hbc_ts_export");
    render = await db.as("hbc_ts_render");
  });
  afterAll(async () => {
    await db.drop();
  });

  it("seeds no run, promotion or export, and every table belongs to the owner", async () => {
    for (const t of ["ts_accuracy_run", "ts_promotion_record", "ts_accuracy_export"]) {
      const n = await db.admin().query(`SELECT count(*)::int AS n FROM test_set.${t}`);
      expect(n.rows[0].n).toBe(0);
      const owner = await db
        .admin()
        .query(
          "SELECT tableowner FROM pg_tables WHERE schemaname = 'test_set' AND tablename = $1",
          [t],
        );
      expect(owner.rows[0].tableowner).toBe("hbc_ts_owner");
    }
  });

  it("lets the app import a run once; a second run ID is refused as a duplicate (BR7.3)", async () => {
    expect(await sqlState(app, INSERT_RUN, [RUN, "run-1", NOW, STAFF])).toBe("ok");
    expect(
      await sqlState(app, INSERT_RUN, ["arn_SyntheticRun0000000002", "run-1", NOW, STAFF]),
    ).toBe("23505");
    expect(
      await sqlState(app, "UPDATE test_set.ts_accuracy_run SET service_approved = false"),
    ).toBe("42501");
    expect(await sqlState(app, "DELETE FROM test_set.ts_accuracy_run")).toBe("42501");
  });

  it("holds one pending record per check; a settled one makes room for the next", async () => {
    expect(await sqlState(app, INSERT_PROMOTION, [P1, "chk_cal-01", RUN, STAFF, NOW])).toBe("ok");
    expect(await sqlState(app, INSERT_PROMOTION, [P2, "chk_cal-01", RUN, STAFF, NOW])).toBe(
      "23505",
    );
    expect(await sqlState(app, INSERT_PROMOTION, [P3, "chk_cal-02", RUN, STAFF, NOW])).toBe("ok");
    expect(
      await sqlState(
        app,
        "UPDATE test_set.ts_promotion_record SET status = 'failed', failed_reason = 'not-applied', settled_at = $2 WHERE promotion_id = $1",
        [P1, NOW],
      ),
    ).toBe("ok");
    expect(await sqlState(app, INSERT_PROMOTION, [P2, "chk_cal-01", RUN, STAFF, NOW])).toBe("ok");
  });

  it("changes a record once, from pending, in its status only; never deletes one", async () => {
    // A settled record never changes again, for any role, the owner included.
    expect(
      await sqlState(
        app,
        "UPDATE test_set.ts_promotion_record SET status = 'applied', failed_reason = NULL WHERE promotion_id = $1",
        [P1],
      ),
    ).toBe("23514");
    expect(
      await sqlState(
        db.admin(),
        "UPDATE test_set.ts_promotion_record SET settled_at = now() WHERE promotion_id = $1",
        [P1],
      ),
    ).toBe("23514");
    // Only status, reason and settled time are granted.
    expect(
      await sqlState(
        app,
        "UPDATE test_set.ts_promotion_record SET bills_with_error = 99 WHERE promotion_id = $1",
        [P3],
      ),
    ).toBe("42501");
    // Even the owner cannot change the counts of a pending record.
    expect(
      await sqlState(
        db.admin(),
        "UPDATE test_set.ts_promotion_record SET measured_precision = 1 WHERE promotion_id = $1",
        [P3],
      ),
    ).toBe("23514");
    expect(await sqlState(app, "DELETE FROM test_set.ts_promotion_record")).toBe("42501");
    expect(await sqlState(db.admin(), "DELETE FROM test_set.ts_promotion_record")).toBe("42501");
    // A failed record needs a reason; a pending one has no settled time.
    expect(
      await sqlState(
        app,
        "UPDATE test_set.ts_promotion_record SET status = 'failed', settled_at = now() WHERE promotion_id = $1",
        [P3],
      ),
    ).toBe("23514");
  });

  it("lets the job role read and settle a pending record, and nothing else", async () => {
    expect(await sqlState(job, "SELECT * FROM test_set.ts_promotion_record")).toBe("ok");
    expect(
      await sqlState(
        job,
        "UPDATE test_set.ts_promotion_record SET status = 'applied', settled_at = $2 WHERE promotion_id = $1",
        [P3, NOW],
      ),
    ).toBe("ok");
    expect(await sqlState(job, INSERT_PROMOTION, [P3, "chk_cal-03", RUN, STAFF, NOW])).toBe(
      "42501",
    );
    expect(await sqlState(job, "SELECT * FROM test_set.ts_accuracy_run")).toBe("42501");
    expect(await sqlState(job, "SELECT * FROM test_set.ts_accuracy_export")).toBe("42501");
  });

  it("lets only the export role insert an accuracy export, and no role change or delete one", async () => {
    const exp = "exp_AAAAAAAAAAAAAAAAAAAAAA";
    expect(await sqlState(app, INSERT_EXPORT, [exp, STAFF, NOW])).toBe("42501");
    expect(await sqlState(exporter, INSERT_EXPORT, [exp, STAFF, NOW])).toBe("ok");
    expect(await sqlState(app, "SELECT * FROM test_set.ts_accuracy_export")).toBe("ok");
    expect(
      await sqlState(db.admin(), "UPDATE test_set.ts_accuracy_export SET sha256 = repeat('c', 64)"),
    ).toBe("42501");
    expect(await sqlState(db.admin(), "DELETE FROM test_set.ts_accuracy_export")).toBe("42501");
    expect(await sqlState(exporter, "SELECT * FROM test_set.ts_promotion_record")).toBe("42501");
    expect(await sqlState(exporter, "SELECT * FROM test_set.ts_accuracy_run")).toBe("42501");
  });

  it("gives the render role nothing in the new tables", async () => {
    for (const t of ["ts_accuracy_run", "ts_promotion_record", "ts_accuracy_export"])
      expect(await sqlState(render, `SELECT * FROM test_set.${t}`)).toBe("42501");
  });

  it("adds a part to the bit set and sees when every part is in it", async () => {
    const q = async (sql: string, values: unknown[]) =>
      (await app.query(sql, values)).rows[0].v as unknown;
    expect(await q("SELECT test_set.ts_hex_with_part('', 3) AS v", [])).toBe("04");
    expect(await q("SELECT test_set.ts_hex_with_part('05', 9) AS v", [])).toBe("0501");
    expect(await q("SELECT test_set.ts_hex_with_part('', 512) AS v", [])).toHaveLength(128);
    expect(await q("SELECT test_set.ts_hex_all_parts('07', 3) AS v", [])).toBe(true);
    expect(await q("SELECT test_set.ts_hex_all_parts('05', 3) AS v", [])).toBe(false);
    expect(await q("SELECT test_set.ts_hex_all_parts('ff', 9) AS v", [])).toBe(false);
    expect(await sqlState(app, "SELECT test_set.ts_hex_with_part('', 513)")).toBe("22003");
    expect(await sqlState(job, "SELECT test_set.ts_hex_with_part('', 1)")).toBe("42501");
  });

  it("lets only the export role lock an archive's bills through the owner's function", async () => {
    expect(
      await sqlState(
        exporter,
        "SELECT * FROM test_set.ts_export_lock_bills('exp_AAAAAAAAAAAAAAAAAAAAAA')",
      ),
    ).toBe("ok");
    expect(
      await sqlState(
        app,
        "SELECT * FROM test_set.ts_export_lock_bills('exp_AAAAAAAAAAAAAAAAAAAAAA')",
      ),
    ).toBe("42501");
    // The export role still cannot lock a bill row itself.
    expect(await sqlState(exporter, "SELECT 1 FROM test_set.ts_test_bill FOR SHARE")).toBe("42501");
  });
});
