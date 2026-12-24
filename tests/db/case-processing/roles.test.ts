// Step 12: case-processing's roles and grants against security-design section 1 (NFR7.2, R-17,
// R-18; infrastructure-specification "Processing record store settings"). Synthetic data only.
import { Pool } from "pg";
import { newId } from "@/contracts/server/ids/newId";
import { applyIntakeMigrations } from "@/units/document-intake/store/migrate";
import { ROLES_SQL as INTAKE_ROLES_SQL } from "../document-intake/diDbHarness";
import {
  createCpTestDatabase,
  describeDb,
  PENDING_STEPS,
  sqlState,
  syntheticId,
  type CpTestDatabase,
} from "./cpDbHarness";

jest.setTimeout(120_000);

const S = "case_processing";
const SESSION = syntheticId("ses", "A");
const JOB = syntheticId("job", "A");

type Privileges = Record<string, string[]>;

/** Table-level privileges a role holds on each table of a schema, as the database records them. */
async function tablePrivileges(admin: Pool, schema: string, role: string): Promise<Privileges> {
  const rows = await admin.query(
    `SELECT c.relname AS tbl, a.privilege_type AS priv
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE n.nspname = $1 AND c.relkind = 'r' AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)
     ORDER BY 1, 2`,
    [schema, role],
  );
  const out: Privileges = {};
  for (const r of rows.rows) (out[r.tbl] ??= []).push(r.priv);
  return out;
}

/** Columns a role may update on each table, from the column grants. */
async function updateColumns(admin: Pool, schema: string, role: string): Promise<Privileges> {
  const rows = await admin.query(
    `SELECT c.relname AS tbl, att.attname AS col
     FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL aclexplode(att.attacl) a
     WHERE n.nspname = $1 AND a.privilege_type = 'UPDATE'
       AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)
     ORDER BY 1, 2`,
    [schema, role],
  );
  const out: Privileges = {};
  for (const r of rows.rows) (out[r.tbl] ??= []).push(r.col);
  return out;
}

const sorted = (values: string[]) => [...values].sort();

async function insertJob(pool: Pool, over: Record<string, unknown> = {}): Promise<string> {
  const row = {
    job_id: JOB,
    session_id: SESSION,
    kind: "first",
    state: "queued",
    from_step: "read",
    queued_at: new Date(),
    steps: PENDING_STEPS,
    ...over,
  };
  const keys = Object.keys(row);
  return sqlState(
    pool,
    `INSERT INTO ${S}.processing_job (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

describeDb("case-processing roles and grants", () => {
  let db: CpTestDatabase;
  let admin: Pool;
  beforeAll(async () => {
    db = await createCpTestDatabase();
    admin = db.admin();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("gives each role its attributes and connection limit", async () => {
    const rows = await admin.query(
      `SELECT rolname, rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls,
              rolconnlimit
       FROM pg_roles WHERE rolname LIKE 'cp\\_%' ORDER BY rolname`,
    );
    const byName = Object.fromEntries(rows.rows.map((r) => [r.rolname, r]));
    expect(Object.keys(byName)).toEqual(["cp_job", "cp_migrate", "cp_operations", "cp_owner"]);
    expect(byName.cp_owner.rolcanlogin).toBe(false);
    expect(byName.cp_migrate).toMatchObject({
      rolcanlogin: true,
      rolcreaterole: true,
      rolconnlimit: 2,
    });
    expect(byName.cp_operations).toMatchObject({
      rolcanlogin: true,
      rolinherit: false,
      rolconnlimit: 24,
    });
    expect(byName.cp_job).toMatchObject({ rolcanlogin: true, rolinherit: false, rolconnlimit: 18 });
    for (const r of rows.rows) {
      expect(r.rolsuper).toBe(false);
      expect(r.rolbypassrls).toBe(false);
      expect(r.rolcreatedb).toBe(false);
      if (r.rolname !== "cp_migrate") expect(r.rolcreaterole).toBe(false);
    }
  });

  it("sets 5 s statement and lock timeouts and 30 s idle in transaction, seen at sign-in", async () => {
    for (const login of ["cp_operations", "cp_job"] as const) {
      const pool = await db.as(login);
      const shown = await pool.query(
        `SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt,
                current_setting('idle_in_transaction_session_timeout') AS it`,
      );
      expect(shown.rows[0]).toEqual({ st: "5s", lt: "5s", it: "30s" });
    }
    const migrate = await db.as("cp_migrate");
    const shown = await migrate.query(
      `SELECT current_setting('statement_timeout') AS st,
              current_setting('idle_in_transaction_session_timeout') AS it`,
    );
    expect(shown.rows[0]).toEqual({ st: "0", it: "30s" });
  });

  it("gives PUBLIC no right on the schema or any table", async () => {
    const schemaAcl = await admin.query(
      `SELECT count(*)::int AS n FROM pg_namespace CROSS JOIN LATERAL aclexplode(nspacl) a
       WHERE nspname = $1 AND a.grantee = 0`,
      [S],
    );
    expect(schemaAcl.rows[0].n).toBe(0);
    const tableAcl = await admin.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE n.nspname = $1 AND a.grantee = 0`,
      [S],
    );
    expect(tableAcl.rows[0].n).toBe(0);
  });

  it("grants cp_operations exactly the security-design matrix", async () => {
    expect(await tablePrivileges(admin, S, "cp_operations")).toEqual({
      processing_closed_session: ["DELETE", "INSERT", "SELECT"],
      processing_job: ["DELETE", "INSERT", "SELECT"],
      processing_rate_count: ["DELETE", "INSERT", "SELECT"],
      scheduled_job_run: ["SELECT"],
      session_processing: ["DELETE", "INSERT", "SELECT"],
      worker_heartbeat: ["SELECT"],
    });
    const columns = await updateColumns(admin, S, "cp_operations");
    expect(Object.keys(columns).sort()).toEqual([
      "processing_job",
      "processing_rate_count",
      "session_processing",
    ]);
    expect(columns.processing_job).toEqual(
      sorted([
        "state",
        "from_step",
        "only_file_ids",
        "queued_at",
        "finished_at",
        "stop_requested",
        "lease_token",
        "lease_holder",
        "lease_expires_at",
        "resume_count",
        "steps",
        "current_step",
        "pages_answered",
        "failed_pages",
        "failure_code",
        "originals_released",
        "release_marker",
        "recorded_end",
        "requeued_at",
      ]),
    );
    expect(columns.session_processing).toEqual(
      sorted(["revision", "photo_pages_seen", "idle_since", "idle_ms"]),
    );
    expect(columns.processing_rate_count).toEqual(sorted(["window_start", "count"]));
  });

  it("grants cp_job exactly the security-design matrix", async () => {
    expect(await tablePrivileges(admin, S, "cp_job")).toEqual({
      processing_job: ["SELECT"],
      scheduled_job_run: ["INSERT", "SELECT", "UPDATE"],
      session_processing: ["SELECT"],
      worker_heartbeat: ["DELETE", "INSERT", "SELECT", "UPDATE"],
    });
    const columns = await updateColumns(admin, S, "cp_job");
    expect(columns.processing_job).toEqual(
      sorted([
        "state",
        "started_at",
        "finished_at",
        "steps",
        "current_step",
        "lease_holder",
        "lease_token",
        "lease_expires_at",
        "run_file_ids",
        "pages_answered",
        "failed_pages",
        "has_photo_pages",
        "check_run_id",
        "run_purpose",
        "findings_revision",
        "rule_library_version",
        "failure_code",
        "originals_released",
        "release_marker",
        "recorded_end",
        "queued_at",
        "requeued_at",
        "from_step",
        "only_file_ids",
      ]),
    );
    expect(columns.processing_job).not.toContain("stop_requested");
    expect(columns.session_processing).toEqual(
      sorted([
        "rule_library_version",
        "rules_from_fallback",
        "photo_pages_seen",
        "revision",
        "first_look_ready_at",
        "report_ready_at",
        "idle_since",
        "idle_ms",
      ]),
    );
  });

  it("lets cp_operations write the rows of its matrix and refuses started_at", async () => {
    const ops = await db.as("cp_operations");
    expect(
      await sqlState(
        ops,
        `INSERT INTO ${S}.session_processing (session_id, created_at) VALUES ($1, now())`,
        [SESSION],
      ),
    ).toBe("ok");
    expect(await insertJob(ops)).toBe("ok");
    expect(
      await sqlState(
        ops,
        `UPDATE ${S}.processing_job SET stop_requested = true WHERE job_id = $1`,
        [JOB],
      ),
    ).toBe("ok");
    expect(
      await sqlState(
        ops,
        `UPDATE ${S}.session_processing SET revision = revision + 1 WHERE session_id = $1`,
        [SESSION],
      ),
    ).toBe("ok");
    expect(
      await sqlState(ops, `UPDATE ${S}.processing_job SET started_at = now() WHERE job_id = $1`, [
        JOB,
      ]),
    ).toBe("42501");
    expect(
      await sqlState(
        ops,
        `UPDATE ${S}.session_processing SET rule_library_version = 'v1' WHERE session_id = $1`,
        [SESSION],
      ),
    ).toBe("42501");
    expect(
      await sqlState(ops, `INSERT INTO ${S}.processing_rate_count VALUES ($1, 'start', now(), 1)`, [
        SESSION,
      ]),
    ).toBe("ok");
    expect(
      await sqlState(ops, `INSERT INTO ${S}.processing_closed_session VALUES ($1, now())`, [
        syntheticId("ses", "Z"),
      ]),
    ).toBe("ok");
    expect(
      await sqlState(
        ops,
        `INSERT INTO ${S}.worker_heartbeat VALUES ('w1', now(), 'r1', now(), null)`,
      ),
    ).toBe("42501");
  });

  it("refuses cp_job inserting or deleting a job and updating stop_requested", async () => {
    const job = await db.as("cp_job");
    expect(
      await insertJob(job, {
        job_id: syntheticId("job", "B"),
        session_id: syntheticId("ses", "B"),
      }),
    ).toBe("42501");
    expect(await sqlState(job, `DELETE FROM ${S}.processing_job WHERE job_id = $1`, [JOB])).toBe(
      "42501",
    );
    expect(
      await sqlState(
        job,
        `UPDATE ${S}.processing_job SET stop_requested = false WHERE job_id = $1`,
        [JOB],
      ),
    ).toBe("42501");
    expect(
      await sqlState(job, `UPDATE ${S}.processing_job SET resume_count = 1 WHERE job_id = $1`, [
        JOB,
      ]),
    ).toBe("42501");
    expect(await sqlState(job, `SELECT * FROM ${S}.processing_rate_count`)).toBe("42501");
    expect(await sqlState(job, `SELECT * FROM ${S}.processing_closed_session`)).toBe("42501");
    expect(
      await sqlState(
        job,
        `INSERT INTO ${S}.session_processing (session_id, created_at) VALUES ($1, now())`,
        [syntheticId("ses", "B")],
      ),
    ).toBe("42501");
  });

  it("lets cp_job write its columns, the run lock and its heartbeat", async () => {
    const job = await db.as("cp_job");
    expect(
      await sqlState(
        job,
        `UPDATE ${S}.processing_job SET steps = $2, current_step = 'read' WHERE job_id = $1`,
        [JOB, PENDING_STEPS],
      ),
    ).toBe("ok");
    expect(
      await sqlState(
        job,
        `UPDATE ${S}.session_processing SET rule_library_version = 'v1', revision = revision + 1 WHERE session_id = $1`,
        [SESSION],
      ),
    ).toBe("ok");
    expect(
      await sqlState(
        job,
        `INSERT INTO ${S}.scheduled_job_run (name, holder, lock_token) VALUES ('sweep', 'w1', 1)`,
      ),
    ).toBe("ok");
    expect(
      await sqlState(
        job,
        `UPDATE ${S}.scheduled_job_run SET last_started_at = now() WHERE name = 'sweep'`,
      ),
    ).toBe("ok");
    expect(await sqlState(job, `DELETE FROM ${S}.scheduled_job_run WHERE name = 'sweep'`)).toBe(
      "42501",
    );
    expect(
      await sqlState(
        job,
        `INSERT INTO ${S}.worker_heartbeat VALUES ('w1', now(), 'r1', now(), null)`,
      ),
    ).toBe("ok");
    expect(await sqlState(job, `DELETE FROM ${S}.worker_heartbeat WHERE worker_id = 'w1'`)).toBe(
      "ok",
    );
  });

  it("refuses the data roles any change of structure, the migrations table and the owner role", async () => {
    for (const login of ["cp_operations", "cp_job"] as const) {
      const pool = await db.as(login);
      expect(await sqlState(pool, `CREATE TABLE ${S}.x (id integer)`)).toBe("42501");
      expect(await sqlState(pool, `ALTER TABLE ${S}.processing_job ADD COLUMN x integer`)).toBe(
        "42501",
      );
      expect(await sqlState(pool, `DROP TABLE ${S}.processing_job`)).toBe("42501");
      expect(await sqlState(pool, `TRUNCATE ${S}.processing_job`)).toBe("42501");
      expect(await sqlState(pool, "CREATE TABLE public.x (id integer)")).toBe("42501");
      expect(await sqlState(pool, `SELECT * FROM ${S}.cp_schema_migrations`)).toBe("42501");
      expect(await sqlState(pool, "SET ROLE cp_owner")).toBe("42501");
    }
    // cp_migrate holds the owner's rights only through SET ROLE.
    const migrate = await db.as("cp_migrate");
    expect(await sqlState(migrate, `SELECT * FROM ${S}.processing_job`)).toBe("42501");
  });

  it("enforces the record shape: unknown state, bad ID, two queued jobs in one session", async () => {
    const ops = await db.as("cp_operations");
    const other = syntheticId("ses", "C");
    expect(
      await insertJob(ops, { job_id: syntheticId("job", "C"), session_id: other, state: "lost" }),
    ).toBe("23514");
    expect(await insertJob(ops, { job_id: "job_short", session_id: other })).toBe("23514");
    expect(
      await insertJob(ops, { job_id: syntheticId("job", "C"), session_id: other, steps: "[]" }),
    ).toBe("23514");
    expect(
      await insertJob(ops, {
        job_id: syntheticId("job", "C"),
        session_id: other,
        state: "failed",
        failure_code: null,
      }),
    ).toBe("23514");
    // A second queued job for SESSION (the first is still queued): refused at commit.
    expect(await insertJob(ops, { job_id: syntheticId("job", "D") })).toBe("23P01");
    // A held job next to the queued one is allowed; a second held job is not.
    expect(
      await insertJob(ops, { job_id: syntheticId("job", "E"), state: "held", queued_at: null }),
    ).toBe("ok");
    expect(
      await insertJob(ops, { job_id: syntheticId("job", "F"), state: "held", queued_at: null }),
    ).toBe("23P01");
  });
});

describeDb("case-processing and document-intake roles stay apart", () => {
  let db: CpTestDatabase;
  let admin: Pool;
  beforeAll(async () => {
    db = await createCpTestDatabase();
    admin = db.admin();
    await admin.query(INTAKE_ROLES_SQL);
    // A password made in this run for the intake migration login, on this throwaway server only.
    const password = newId("JobId").slice("job_".length);
    await admin.query(`ALTER ROLE di_migrate PASSWORD '${password}'`);
    const url = new URL(db.url);
    url.username = "di_migrate";
    url.password = password;
    await applyIntakeMigrations(url.toString());
  });
  afterAll(async () => {
    await db.drop();
  });

  it("gives neither unit's roles any right on the other's schema", async () => {
    const check = async (schema: string, roles: string[]) => {
      for (const role of roles) {
        const usage = await admin.query("SELECT has_schema_privilege($1, $2, 'USAGE') AS ok", [
          role,
          schema,
        ]);
        expect([role, schema, usage.rows[0].ok]).toEqual([role, schema, false]);
        const tables = await tablePrivileges(admin, schema, role);
        expect([role, schema, tables]).toEqual([role, schema, {}]);
      }
    };
    await check("document_intake", ["cp_operations", "cp_job", "cp_migrate", "cp_owner"]);
    await check(S, ["di_web", "di_worker", "di_migrate", "di_owner"]);
    const ops = await db.as("cp_operations");
    expect(await sqlState(ops, "SELECT * FROM document_intake.uploaded_file")).toBe("42501");
  });
});
