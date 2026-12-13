// Step 5: the record-store roles (security-design section 2; Infra R-06, R-16; Q9).
import { createRecordTestDatabase, describeDb, type RecordTestDatabase } from "./recordDbHarness";

jest.setTimeout(120_000);

const EXPECTED = {
  hbc_rec_writer: { timeout: "4s", limit: 30 },
  hbc_rec_reader: { timeout: "15s", limit: 10 },
  hbc_rec_total: { timeout: "4s", limit: 1 },
  hbc_rec_deletion: { timeout: "4s", limit: 4 },
} as const;

describeDb("record-store roles", () => {
  let db: RecordTestDatabase;
  beforeAll(async () => {
    db = await createRecordTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("gives each function role LOGIN, its time limits and its connection limit", async () => {
    for (const [role, want] of Object.entries(EXPECTED)) {
      const row = await db.admin().query(
        `SELECT r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolconnlimit,
                (SELECT s.setconfig FROM pg_db_role_setting s
                 WHERE s.setrole = r.oid AND s.setdatabase = 0) AS config
         FROM pg_roles r WHERE r.rolname = $1`,
        [role],
      );
      const r = row.rows[0];
      expect(r).toEqual(
        expect.objectContaining({
          rolcanlogin: true,
          rolsuper: false,
          rolbypassrls: false,
          rolconnlimit: want.limit,
        }),
      );
      expect(r.config).toEqual(
        expect.arrayContaining([
          `statement_timeout=${want.timeout}`,
          "idle_in_transaction_session_timeout=30s",
        ]),
      );
    }
  });

  it("keeps the owner unable to sign in, not a superuser and without row-security bypass", async () => {
    const row = await db
      .admin()
      .query(
        "SELECT rolcanlogin, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'hbc_rec_owner'",
      );
    expect(row.rows[0]).toEqual({ rolcanlogin: false, rolsuper: false, rolbypassrls: false });
  });

  it("lets the migrator reach the owner only through SET ROLE", async () => {
    const grant = await db.admin().query(`
      SELECT m.inherit_option, m.set_option FROM pg_auth_members m
      WHERE m.roleid = 'hbc_rec_owner'::regrole AND m.member = 'hbc_rec_migrator'::regrole`);
    expect(grant.rows).toEqual([{ inherit_option: false, set_option: true }]);
    const migrator = await db.as("hbc_rec_migrator");
    await expect(migrator.query("SELECT count FROM record_store.insurance_total")).rejects.toThrow(
      /permission denied/,
    );
    const client = await migrator.connect();
    try {
      await client.query("SET ROLE hbc_rec_owner");
      const total = await client.query("SELECT count FROM record_store.insurance_total");
      expect(total.rows).toEqual([{ count: "0" }]);
    } finally {
      await client.query("RESET ROLE").catch(() => undefined);
      client.release();
    }
  });

  it("applies the role's time limit to a signed-in session", async () => {
    const reader = await db.as("hbc_rec_reader");
    const shown = await reader.query("SHOW statement_timeout");
    expect(shown.rows[0].statement_timeout).toBe("15s");
    const writer = await db.as("hbc_rec_writer");
    expect((await writer.query("SHOW statement_timeout")).rows[0].statement_timeout).toBe("4s");
  });
});
