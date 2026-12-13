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
