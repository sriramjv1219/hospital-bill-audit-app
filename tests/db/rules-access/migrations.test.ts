// Step 4 (database job): the migrations apply in order to an empty database, an applied file that
// changed is refused, nothing is seeded, and the permission matrix holds (NFR3.4, NFR15.1, BR1.4,
// BR2.7, BR5.1). Synthetic data only.
import { Pool } from "pg";
import { applyMigrations, readMigrations } from "@/units/rules-access/store/migrate";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

const CHANGE = "chg_AAAAAAAAAAAAAAAAAAAAAA";
const STAFF = "stf_BBBBBBBBBBBBBBBBBBBBBB";
const LIBRARY_TABLES = ["rule_changes", "library_versions", "library_revisions"];
const ROLES = ["hbc_app", "hbc_worker", "hbc_retention", "hbc_setup", "hbc_migration_owner"];

describeDb("migrations and permissions (real PostgreSQL)", () => {
  let db: TestDatabase;
  let pool: Pool;
  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool();
  });
  afterAll(async () => {
    await db.drop();
  });

  /** Runs `sql` as `role` in its own transaction; resolves to the error code or "ok". */
  async function as(role: string, sql: string, params: unknown[] = []): Promise<string> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL ROLE ${role}`);
      await client.query(sql, params);
      await client.query("ROLLBACK");
      return "ok";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      return (error as { code?: string }).code ?? "error";
    } finally {
      client.release();
    }
  }

  const insertChange = (status = "proposed") =>
    `INSERT INTO rule_changes (change_id, kind, status, edits, why, source, proposed_by, proposed_at${
      status === "approved"
        ? ", approved_by, approved_at, library_version, self_approved, self_approval_reason"
        : ""
    }) VALUES ('${CHANGE}', 'edit', '${status}', '[]'::jsonb, 'w', 's', '${STAFF}', now()${
      status === "approved" ? `, '${STAFF}', now(), 1, true, 'r'` : ""
    })`;

  it("applied every numbered file in order from empty, with its checksum recorded", async () => {
    const files = readMigrations();
    const rows = await pool.query("SELECT id, name, checksum FROM schema_migrations ORDER BY id");
    expect(rows.rows.map((r) => r.name)).toEqual(files.map((f) => f.name));
    expect(rows.rows.map((r) => r.checksum)).toEqual(files.map((f) => f.checksum));
  });

  it("applies again as a no-op, and refuses an applied file that has since changed", async () => {
    const files = readMigrations();
    const again = await applyMigrations(db.url, files);
    expect(again.applied).toEqual([]);
    expect(again.alreadyApplied).toHaveLength(files.length);
    const changed = files.map((f, i) =>
      i === 0 ? { ...f, sql: `${f.sql}\n-- edited`, checksum: "f".repeat(64) } : f,
    );
    await expect(applyMigrations(db.url, changed)).rejects.toThrow(/changed after it was applied/);
  });

  it("seeds no library, check, account or version row (NFR15.1)", async () => {
    for (const table of LIBRARY_TABLES) {
      const count = await pool.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(count.rows[0].n).toBe(0);
    }
  });

  it("creates the five roles, none able to log in", async () => {
    const roles = await pool.query(
      "SELECT rolname, rolcanlogin, rolsuper FROM pg_roles WHERE rolname = ANY($1)",
      [ROLES],
    );
    expect(roles.rows.map((r) => r.rolname).sort()).toEqual([...ROLES].sort());
    expect(roles.rows.every((r) => !r.rolcanlogin && !r.rolsuper)).toBe(true);
  });

  it("the migration owner owns the tables; no other role can create anything (the app role cannot create tables)", async () => {
    const owners = await pool.query(
      "SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1)",
      [LIBRARY_TABLES],
    );
    expect(owners.rows.every((r) => r.tableowner === "hbc_migration_owner")).toBe(true);
    for (const role of ["hbc_app", "hbc_worker", "hbc_retention", "hbc_setup"]) {
      expect(await as(role, "CREATE TABLE sneaky (id int)")).toBe("42501");
    }
    expect(await as("hbc_migration_owner", "CREATE TABLE fine_here (id int)")).toBe("ok");
  });

  it("gives no role the right to update or delete a revision or a version, or to delete a change", async () => {
    for (const role of ROLES.filter((r) => r !== "hbc_migration_owner")) {
      for (const table of ["library_revisions", "library_versions"]) {
        const privileges = await pool.query(
          "SELECT has_table_privilege($1, $2, 'UPDATE') AS u, has_table_privilege($1, $2, 'DELETE') AS d, has_table_privilege($1, $2, 'TRUNCATE') AS t",
          [role, table],
        );
        expect(privileges.rows[0]).toEqual({ u: false, d: false, t: false });
      }
      const change = await pool.query(
        "SELECT has_table_privilege($1, 'rule_changes', 'DELETE') AS d",
        [role],
      );
      expect(change.rows[0].d).toBe(false);
    }
  });

  it("the worker only reads; the app and the set-up role read and write", async () => {
    expect(await as("hbc_worker", "SELECT * FROM library_revisions")).toBe("ok");
    expect(await as("hbc_worker", insertChange())).toBe("42501");
    expect(await as("hbc_retention", "SELECT * FROM library_revisions")).toBe("42501");
    for (const role of ["hbc_app", "hbc_setup"]) expect(await as(role, insertChange())).toBe("ok");
  });

  it("stops a revision or a version from changing, even for the table's owner and the superuser (BR1.4, BR5.1)", async () => {
    await pool.query(insertChange("proposed"));
    // The change and its version are written in one transaction: the link between them is checked at commit.
    const writer = await pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query(
        "UPDATE rule_changes SET status = 'approved', approved_by = $1, approved_at = now(), library_version = 1, self_approved = true, self_approval_reason = 'r' WHERE change_id = $2",
        [STAFF, CHANGE],
      );
      await writer.query(
        "INSERT INTO library_versions (number, published_at, change_id, chain_hash) VALUES (1, now(), $1, $2)",
        [CHANGE, "a".repeat(64)],
      );
      await writer.query(
        `INSERT INTO library_revisions (item_type, item_key, revision, list_name, value, source, effective_from, owner, review_date, library_version)
         VALUES ('reference-item', 'gst-rate/a', 1, 'gst-rate', '{"value":{"rate":0.1}}', 's', '2026-01-01', $1, '2027-01-01', 1)`,
        [STAFF],
      );
      await writer.query("COMMIT");
    } finally {
      writer.release();
    }
    for (const role of ["hbc_migration_owner", "postgres"]) {
      const prefix = role === "postgres" ? "" : `SET LOCAL ROLE ${role};`;
      for (const statement of [
        "UPDATE library_revisions SET source = 'x'",
        "DELETE FROM library_revisions",
        "TRUNCATE library_revisions",
        "UPDATE library_versions SET chain_hash = repeat('b', 64)",
        "DELETE FROM library_versions",
        "TRUNCATE library_versions",
      ]) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          if (prefix) await client.query(prefix);
          // A table another table points at cannot be truncated at all (0A000); the rest hit the trigger.
          await expect(client.query(statement)).rejects.toMatchObject({
            code: expect.stringMatching(/^(P0001|0A000)$/),
          });
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      }
    }
  });

  it("stops a closed change from changing or being removed, and allows proposed to closed once (BR2.7)", async () => {
    // The change above is already approved.
    for (const sql of [
      "UPDATE rule_changes SET why = 'edited'",
      "UPDATE rule_changes SET status = 'withdrawn', closed_reason = 'withdrawn', approved_by = NULL, approved_at = NULL, library_version = NULL, self_approved = false, self_approval_reason = NULL",
      "DELETE FROM rule_changes",
      "TRUNCATE rule_changes",
    ]) {
      await expect(pool.query(sql)).rejects.toMatchObject({
        code: expect.stringMatching(/^(P0001|0A000)$/),
      });
    }
    const other = "chg_CCCCCCCCCCCCCCCCCCCCCC";
    await pool.query(
      "INSERT INTO rule_changes (change_id, kind, status, edits, why, source, proposed_by, proposed_at) VALUES ($1, 'edit', 'proposed', '[]', 'w', 's', $2, now())",
      [other, STAFF],
    );
    await expect(
      pool.query("UPDATE rule_changes SET why = 'x' WHERE change_id = $1", [other]),
    ).rejects.toMatchObject({ code: "P0001" });
    await pool.query(
      "UPDATE rule_changes SET status = 'withdrawn', closed_reason = 'withdrawn' WHERE change_id = $1",
      [other],
    );
    await expect(
      pool.query(
        "UPDATE rule_changes SET status = 'proposed', closed_reason = NULL WHERE change_id = $1",
        [other],
      ),
    ).rejects.toMatchObject({ code: "P0001" });
  });

  it("numbers versions and revisions one after another (BR1.4, BR5.1)", async () => {
    const third = "chg_DDDDDDDDDDDDDDDDDDDDDD";
    await pool.query(
      "INSERT INTO rule_changes (change_id, kind, status, edits, why, source, proposed_by, proposed_at) VALUES ($1, 'edit', 'proposed', '[]', 'w', 's', $2, now())",
      [third, STAFF],
    );
    await expect(
      pool.query(
        "INSERT INTO library_versions (number, published_at, change_id, chain_hash) VALUES (3, now(), $1, $2)",
        [third, "c".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "P0001" });
    await expect(
      pool.query(
        `INSERT INTO library_revisions (item_type, item_key, revision, list_name, value, source, effective_from, owner, review_date, library_version)
         VALUES ('reference-item', 'gst-rate/a', 3, 'gst-rate', '{}', 's', '2026-01-01', $1, '2027-01-01', 1)`,
        [STAFF],
      ),
    ).rejects.toMatchObject({ code: "P0001" });
  });

  it("checks provenance in the table itself: a malformed owner, a review date before the start, an unknown kind", async () => {
    const bad = (owner: string, review: string, type = "reference-item") =>
      pool.query(
        `INSERT INTO library_revisions (item_type, item_key, revision, list_name, value, source, effective_from, owner, review_date, library_version)
         VALUES ($1, 'gst-rate/z', 1, 'gst-rate', '{}', 's', '2026-06-01', $2, $3, 1)`,
        [type, owner, review],
      );
    await expect(bad("someone", "2027-01-01")).rejects.toMatchObject({ code: "23514" });
    await expect(bad(STAFF, "2026-05-31")).rejects.toMatchObject({ code: "23514" });
    await expect(bad(STAFF, "2027-01-01", "mystery")).rejects.toMatchObject({ code: "23514" });
  });
});
