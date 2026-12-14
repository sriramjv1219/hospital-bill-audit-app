// Step 8: the Bolt 24 rows of the role matrix (security-design section 1). Each listed right
// succeeds; a sample of unlisted rights is refused with 42501 (insufficient privilege).
import type { Pool } from "pg";
import { createTsTestDatabase, describeDb, sqlState, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const BILL = "tbl_AAAAAAAAAAAAAAAAAAAAAA";
const STAFF = "stf_AAAAAAAAAAAAAAAAAAAAAA";
const NOW = "2026-12-13T10:00:00Z";

const INSERT_BILL = `INSERT INTO test_set.ts_test_bill (test_bill_id, source, state, indian_state,
  hospital_type, procedure_type, bill_type, document_format, capture_quality,
  has_discharge_summary, registered_at) VALUES ($1, 'synthetic', 'in-set', 'kerala', 'private',
  'appendectomy', 'final', 'pdf', 'digital', true, $2)`;
const INSERT_UPLOAD = `INSERT INTO test_set.ts_upload_session (upload_id, test_bill_id, page_number,
  format, total_bytes, chunk_count, state, created_by, created_at, expires_at)
  VALUES ($1, $2, 1, 'png', 10, 1, 'open', $3, $4, $4)`;
const INSERT_EVENT = `INSERT INTO test_set.ts_deletion_event (event_id, test_bill_id, kind, at)
  VALUES ($1, $2, 'identifier-found', $3)`;

describeDb("test-set role matrix (Bolt 24 rows)", () => {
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

  describe("app", () => {
    it("registers a bill, reads and updates it", async () => {
      expect(await sqlState(app, INSERT_BILL, [BILL, NOW])).toBe("ok");
      expect(await sqlState(app, "SELECT * FROM test_set.ts_test_bill")).toBe("ok");
      expect(
        await sqlState(app, "UPDATE test_set.ts_test_bill SET redacted_by = $1", [STAFF]),
      ).toBe("ok");
    });

    it("inserts and updates an upload session but cannot delete one", async () => {
      expect(
        await sqlState(app, INSERT_UPLOAD, ["upl_AAAAAAAAAAAAAAAAAAAAAA", BILL, STAFF, NOW]),
      ).toBe("ok");
      expect(
        await sqlState(app, "UPDATE test_set.ts_upload_session SET chunks = '{\"1\":10}'"),
      ).toBe("ok");
      expect(await sqlState(app, "DELETE FROM test_set.ts_upload_session")).toBe("42501");
    });

    it("inserts a deletion event but can neither change nor delete one", async () => {
      expect(await sqlState(app, INSERT_EVENT, ["del_AAAAAAAAAAAAAAAAAAAAAA", BILL, NOW])).toBe(
        "ok",
      );
      expect(
        await sqlState(app, "UPDATE test_set.ts_deletion_event SET kind = 'archive-expired'"),
      ).toBe("42501");
      expect(await sqlState(app, "DELETE FROM test_set.ts_deletion_event")).toBe("42501");
    });

    it("cannot read or change the migrations table, or create a table", async () => {
      expect(await sqlState(app, "SELECT * FROM test_set.ts_schema_migrations")).toBe("42501");
      expect(await sqlState(app, "CREATE TABLE test_set.x (id int)")).toBe("42501");
    });
  });

  describe("job", () => {
    it("reads bills, files, consents and upload sessions", async () => {
      for (const t of ["ts_test_bill", "ts_bill_file", "ts_consent", "ts_upload_session"]) {
        expect(await sqlState(job, `SELECT * FROM test_set.${t}`)).toBe("ok");
      }
    });

    it("closes and deletes an upload session and inserts a deletion event", async () => {
      expect(
        await sqlState(
          job,
          "UPDATE test_set.ts_upload_session SET state = 'abandoned', closed_at = now()",
        ),
      ).toBe("ok");
      expect(await sqlState(job, INSERT_EVENT, ["del_BBBBBBBBBBBBBBBBBBBBBB", BILL, NOW])).toBe(
        "ok",
      );
      expect(await sqlState(job, "DELETE FROM test_set.ts_upload_session")).toBe("ok");
    });

    it("cannot read labels or reconciliations, change upload chunks or touch bills", async () => {
      expect(await sqlState(job, "SELECT * FROM test_set.ts_label")).toBe("42501");
      expect(await sqlState(job, "SELECT * FROM test_set.ts_reconciliation")).toBe("42501");
      expect(await sqlState(job, "UPDATE test_set.ts_upload_session SET chunks = '{}'")).toBe(
        "42501",
      );
      expect(await sqlState(job, "DELETE FROM test_set.ts_test_bill")).toBe("42501");
      expect(await sqlState(job, "SELECT * FROM test_set.ts_deletion_event")).toBe("42501");
    });
  });

  describe("export", () => {
    it("reads bills, labels, reconciliations and bill files, and inserts a deletion event", async () => {
      for (const t of ["ts_test_bill", "ts_label", "ts_reconciliation", "ts_bill_file"]) {
        expect(await sqlState(exporter, `SELECT * FROM test_set.${t}`)).toBe("ok");
      }
      expect(
        await sqlState(exporter, INSERT_EVENT, ["del_CCCCCCCCCCCCCCCCCCCCCC", BILL, NOW]),
      ).toBe("ok");
    });

    it("cannot read consents, change a bill or delete anything", async () => {
      expect(await sqlState(exporter, "SELECT * FROM test_set.ts_consent")).toBe("42501");
      expect(await sqlState(exporter, "UPDATE test_set.ts_test_bill SET state = 'in-set'")).toBe(
        "42501",
      );
      expect(await sqlState(exporter, "DELETE FROM test_set.ts_label")).toBe("42501");
    });
  });

  describe("render", () => {
    it("reads only the bill-file columns it needs", async () => {
      expect(
        await sqlState(
          render,
          "SELECT test_bill_id, kind, page_number, file_format, page_count FROM test_set.ts_bill_file",
        ),
      ).toBe("ok");
      expect(await sqlState(render, "SELECT sha256 FROM test_set.ts_bill_file")).toBe("42501");
    });

    it("cannot read bills, labels or consents, or write a deletion event", async () => {
      expect(await sqlState(render, "SELECT * FROM test_set.ts_test_bill")).toBe("42501");
      expect(await sqlState(render, "SELECT * FROM test_set.ts_label")).toBe("42501");
      expect(await sqlState(render, "SELECT * FROM test_set.ts_consent")).toBe("42501");
      expect(await sqlState(render, INSERT_EVENT, ["del_DDDDDDDDDDDDDDDDDDDDDD", BILL, NOW])).toBe(
        "42501",
      );
    });
  });
});

// Step 29: the Bolt 25 rows of the role matrix (security-design sections 1, 6, 7 and 14): withdrawal
// records, queued deletions, the beta key, export archives and the render columns. A value a column
// grant cannot limit (which archive state a role may set, which bill the job may delete) is refused
// by a trigger with 23514 or 42501. No role, the owner included, can change or delete a deletion
// event.
const BETA_BILL = "tbl_BETAAAAAAAAAAAAAAAAAAA";
const BETA_CONSENT = "ccn_BETAAAAAAAAAAAAAAAAAAA";
const WRITTEN_CONSENT = "ccn_WRITAAAAAAAAAAAAAAAAAA";
const ARCHIVE = "exp_AAAAAAAAAAAAAAAAAAAAAA";
const WITHDRAWAL = "wdr_AAAAAAAAAAAAAAAAAAAAAA";

const INSERT_CONSENT = `INSERT INTO test_set.ts_consent (consent_id, consent_kind, reference_code,
  given_on, collected_by) VALUES ($1, $2, $3, '2026-12-01', $4)`;
const INSERT_BETA_BILL = `INSERT INTO test_set.ts_test_bill (test_bill_id, source, state, consent_id,
  indian_state, hospital_type, procedure_type, bill_type, document_format, capture_quality,
  has_discharge_summary, registered_at) VALUES ($1, 'beta', 'awaiting-redaction', $2, 'unknown',
  'unknown', 'unknown', 'final', 'pdf', 'digital', false, $3)`;
const INSERT_ORIGINAL = `INSERT INTO test_set.ts_bill_file (test_bill_id, kind, page_number,
  file_format, sha256, size_bytes, stored_at, delete_by, page_count) VALUES ($1,
  'quarantined-original', 1, 'pdf', repeat('a', 64), 10, $2, $2::timestamptz + interval '7 days', 3)`;
const INSERT_WITHDRAWAL = `INSERT INTO test_set.ts_withdrawal (withdrawal_id, test_bill_id,
  requested_by, processed_by, withdrawn_at, content_deleted_at, backup_expires_at)
  VALUES ($1, $2, 'staff', $3, $4, $4, $4::timestamptz + interval '720 hours')`;
const INSERT_PENDING = `INSERT INTO test_set.ts_file_deletion_pending (key, withdrawal_id,
  test_bill_id, queued_at) VALUES ($1, $2, $3, $4)`;
const INSERT_ARCHIVE = `INSERT INTO test_set.ts_export_archive (export_id, state, created_by,
  created_at) VALUES ($1, 'building', $2, $3)`;
const READY = `UPDATE test_set.ts_export_archive SET generation = 1, state = 'ready',
  ready_generation = 1, part_count = 1, sha256 = repeat('b', 64), built_at = now(),
  expires_at = now() + interval '1 hour' WHERE export_id = $1`;

describeDb("test-set role matrix (Bolt 25 rows)", () => {
  let db: TsTestDatabase;
  let admin: Pool;
  let app: Pool;
  let job: Pool;
  let exporter: Pool;
  let render: Pool;
  beforeAll(async () => {
    db = await createTsTestDatabase();
    admin = db.admin();
    app = await db.as("hbc_ts_app");
    job = await db.as("hbc_ts_job");
    exporter = await db.as("hbc_ts_export");
    render = await db.as("hbc_ts_render");
    await admin.query(INSERT_BILL, [BILL, NOW]);
    await admin.query(INSERT_CONSENT, [BETA_CONSENT, "beta", "BETA000001", null]);
    await admin.query(INSERT_CONSENT, [
      WRITTEN_CONSENT,
      "personal-network-written",
      "WRIT01",
      STAFF,
    ]);
    await admin.query(INSERT_BETA_BILL, [BETA_BILL, BETA_CONSENT, NOW]);
    await admin.query(INSERT_ORIGINAL, [BETA_BILL, NOW]);
  });
  afterAll(async () => {
    await db.drop();
  });

  describe("app", () => {
    it("inserts a withdrawal record but can neither change nor delete it", async () => {
      expect(await sqlState(app, INSERT_WITHDRAWAL, [WITHDRAWAL, BILL, STAFF, NOW])).toBe("ok");
      expect(await sqlState(app, "UPDATE test_set.ts_withdrawal SET completed_at = now()")).toBe(
        "42501",
      );
      expect(await sqlState(app, "DELETE FROM test_set.ts_withdrawal")).toBe("42501");
    });

    it("queues a file deletion but cannot remove or change the row", async () => {
      expect(
        await sqlState(app, INSERT_PENDING, [`bills/${BILL}/page-01.png`, WITHDRAWAL, BILL, NOW]),
      ).toBe("ok");
      expect(await sqlState(app, "DELETE FROM test_set.ts_file_deletion_pending")).toBe("42501");
      expect(await sqlState(app, "UPDATE test_set.ts_file_deletion_pending SET attempts = 1")).toBe(
        "42501",
      );
    });

    it("inserts and replaces a beta hand-over key but cannot delete one", async () => {
      const sql = `INSERT INTO test_set.ts_beta_handover_key (sha256, test_bill_id, accepted_at)
        VALUES (repeat('c', 64), $1, $2) ON CONFLICT (sha256) DO UPDATE SET accepted_at = EXCLUDED.accepted_at`;
      expect(await sqlState(app, sql, [BETA_BILL, NOW])).toBe("ok");
      expect(await sqlState(app, sql, [BETA_BILL, NOW])).toBe("ok");
      expect(await sqlState(app, "DELETE FROM test_set.ts_beta_handover_key")).toBe("42501");
    });

    it("creates an archive with its selection and may set it withdrawn, never ready", async () => {
      expect(await sqlState(app, INSERT_ARCHIVE, [ARCHIVE, STAFF, NOW])).toBe("ok");
      expect(
        await sqlState(
          app,
          "INSERT INTO test_set.ts_export_archive_bill (export_id, test_bill_id) VALUES ($1, $2)",
          [ARCHIVE, BILL],
        ),
      ).toBe("ok");
      expect(await sqlState(app, "UPDATE test_set.ts_export_archive SET generation = 5")).toBe(
        "42501",
      );
      expect(await sqlState(app, "DELETE FROM test_set.ts_export_archive")).toBe("42501");
      expect(await sqlState(app, "DELETE FROM test_set.ts_export_archive_bill")).toBe("42501");
    });
  });

  describe("export", () => {
    it("reads the selection and finishes a build, but may not expire one", async () => {
      expect(await sqlState(exporter, "SELECT * FROM test_set.ts_export_archive_bill")).toBe("ok");
      expect(
        await sqlState(
          exporter,
          "UPDATE test_set.ts_export_archive SET claimed_at = now(), last_progress_at = now(), attempts = 1",
        ),
      ).toBe("ok");
      expect(
        await sqlState(
          exporter,
          "UPDATE test_set.ts_export_archive SET state = 'expired', closed_at = now()",
        ),
      ).toBe("23514");
      expect(await sqlState(exporter, READY, [ARCHIVE])).toBe("ok");
    });

    it("cannot create or delete an archive, or read withdrawals and queued deletions", async () => {
      expect(
        await sqlState(exporter, INSERT_ARCHIVE, ["exp_BBBBBBBBBBBBBBBBBBBBBB", STAFF, NOW]),
      ).toBe("42501");
      expect(await sqlState(exporter, "DELETE FROM test_set.ts_export_archive")).toBe("42501");
      expect(await sqlState(exporter, "SELECT * FROM test_set.ts_withdrawal")).toBe("42501");
      expect(await sqlState(exporter, "SELECT * FROM test_set.ts_file_deletion_pending")).toBe(
        "42501",
      );
    });
  });

  describe("app, after the build", () => {
    it("may not set a ready archive back to building, and may mark it downloaded", async () => {
      expect(await sqlState(app, "UPDATE test_set.ts_export_archive SET state = 'building'")).toBe(
        "23514",
      );
      expect(
        await sqlState(
          app,
          "UPDATE test_set.ts_export_archive SET state = 'downloaded', closed_at = now(), parts_served = '01'",
        ),
      ).toBe("ok");
    });
  });

  describe("job", () => {
    it("reads the Bolt 25 tables and completes a withdrawal, nothing more of it", async () => {
      for (const t of [
        "ts_withdrawal",
        "ts_file_deletion_pending",
        "ts_export_archive",
        "ts_export_archive_bill",
        "ts_beta_handover_key",
      ]) {
        expect(await sqlState(job, `SELECT * FROM test_set.${t}`)).toBe("ok");
      }
      expect(
        await sqlState(
          job,
          "UPDATE test_set.ts_withdrawal SET caches_cleared_at = now(), completed_at = now()",
        ),
      ).toBe("ok");
      expect(
        await sqlState(job, "UPDATE test_set.ts_withdrawal SET processed_by = $1", [STAFF]),
      ).toBe("42501");
    });

    it("raises attempts on, queues and removes deletion rows", async () => {
      expect(
        await sqlState(job, "UPDATE test_set.ts_file_deletion_pending SET attempts = attempts + 1"),
      ).toBe("ok");
      expect(
        await sqlState(job, INSERT_PENDING, [
          `quarantine/${BETA_BILL}/original.pdf`,
          null,
          BETA_BILL,
          NOW,
        ]),
      ).toBe("ok");
      expect(await sqlState(job, "DELETE FROM test_set.ts_file_deletion_pending")).toBe("ok");
    });

    it("may expire or delete an archive, never make one ready, and deletes closed rows", async () => {
      expect(await sqlState(job, "UPDATE test_set.ts_export_archive SET state = 'ready'")).toBe(
        "23514",
      );
      expect(
        await sqlState(
          job,
          "UPDATE test_set.ts_export_archive SET state = 'deleted', closed_at = now()",
        ),
      ).toBe("ok");
      expect(await sqlState(job, "DELETE FROM test_set.ts_export_archive")).toBe("ok");
      expect(await sqlState(job, "DELETE FROM test_set.ts_beta_handover_key")).toBe("ok");
    });

    it("deletes an expired quarantine bill with its beta consent, and no other bill or consent", async () => {
      expect(
        await sqlState(job, "DELETE FROM test_set.ts_test_bill WHERE test_bill_id = $1", [BILL]),
      ).toBe("42501");
      expect(
        await sqlState(job, "DELETE FROM test_set.ts_consent WHERE consent_id = $1", [
          WRITTEN_CONSENT,
        ]),
      ).toBe("42501");
      expect(
        await sqlState(job, "DELETE FROM test_set.ts_test_bill WHERE test_bill_id = $1", [
          BETA_BILL,
        ]),
      ).toBe("ok");
      expect(
        await sqlState(job, "DELETE FROM test_set.ts_consent WHERE consent_id = $1", [
          BETA_CONSENT,
        ]),
      ).toBe("ok");
    });
  });

  describe("render", () => {
    it("reads and updates the render columns only", async () => {
      await admin.query(INSERT_CONSENT, ["ccn_BETBBBBBBBBBBBBBBBBBBB", "beta", "BETA000002", null]);
      await admin.query(INSERT_BETA_BILL, [
        "tbl_BETBBBBBBBBBBBBBBBBBBB",
        "ccn_BETBBBBBBBBBBBBBBBBBBB",
        NOW,
      ]);
      await admin.query(INSERT_ORIGINAL, ["tbl_BETBBBBBBBBBBBBBBBBBBB", NOW]);
      expect(
        await sqlState(
          render,
          `SELECT test_bill_id, page_count, pages_rendered, render_claimed_at, render_attempts,
             stored_at FROM test_set.ts_bill_file`,
        ),
      ).toBe("ok");
      expect(
        await sqlState(
          render,
          `UPDATE test_set.ts_bill_file SET pages_rendered = 1, render_claimed_at = now(),
             render_attempts = render_attempts + 1 WHERE kind = 'quarantined-original'`,
        ),
      ).toBe("ok");
      expect(
        await sqlState(render, "UPDATE test_set.ts_bill_file SET sha256 = repeat('d', 64)"),
      ).toBe("42501");
      expect(await sqlState(render, "SELECT delete_by FROM test_set.ts_bill_file")).toBe("42501");
    });

    it("cannot read withdrawals, queued deletions, archives or beta keys", async () => {
      for (const t of [
        "ts_withdrawal",
        "ts_file_deletion_pending",
        "ts_export_archive",
        "ts_beta_handover_key",
      ]) {
        expect(await sqlState(render, `SELECT * FROM test_set.${t}`)).toBe("42501");
      }
    });
  });

  describe("deletion events", () => {
    it("can be deleted or changed by no role, the owner included", async () => {
      await admin.query(INSERT_EVENT, ["del_EEEEEEEEEEEEEEEEEEEEEE", BILL, NOW]);
      for (const pool of [app, job, exporter, render, admin]) {
        expect(await sqlState(pool, "DELETE FROM test_set.ts_deletion_event")).toBe("42501");
        expect(
          await sqlState(pool, "UPDATE test_set.ts_deletion_event SET kind = 'archive-expired'"),
        ).toBe("42501");
      }
      const left = await admin.query("SELECT count(*)::int AS n FROM test_set.ts_deletion_event");
      expect(left.rows[0].n).toBe(1);
    });
  });

  it("refuses a withdrawal record whose backup expiry is not 30 days after the request", async () => {
    expect(
      await sqlState(
        admin,
        `INSERT INTO test_set.ts_withdrawal (withdrawal_id, test_bill_id, requested_by,
           processed_by, withdrawn_at, content_deleted_at, backup_expires_at)
         VALUES ('wdr_BBBBBBBBBBBBBBBBBBBBBB', 'tbl_CCCCCCCCCCCCCCCCCCCCCC', 'staff', $1, $2, $2,
           $2::timestamptz + interval '29 days')`,
        [STAFF, NOW],
      ),
    ).toBe("23514");
  });
});
