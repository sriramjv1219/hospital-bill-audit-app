// Step 8: the test-set roles (security-design section 1; infra role settings; R-13 timeouts).
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const EXPECTED = {
  hbc_ts_app: { statement: "5s", lock: "5s", limit: 25 },
  hbc_ts_job: { statement: "5s", lock: "5s", limit: 4 },
  hbc_ts_export: { statement: "15s", lock: "10s", limit: 2 },
  hbc_ts_render: { statement: "5s", lock: "5s", limit: 2 },
} as const;

async function role(db: TsTestDatabase, name: string) {
  const row = await db.admin().query(
    `SELECT r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolinherit, r.rolconnlimit,
            r.rolcreatedb, r.rolcreaterole,
            (SELECT s.setconfig FROM pg_db_role_setting s
             WHERE s.setrole = r.oid AND s.setdatabase = 0) AS config
     FROM pg_roles r WHERE r.rolname = $1`,
    [name],
  );
  return row.rows[0];
}

describeDb("test-set roles", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it.each(Object.entries(EXPECTED))(
    "gives %s LOGIN, its timeouts and its connection limit",
    async (name, want) => {
      const r = await role(db, name);
      expect(r).toEqual(
        expect.objectContaining({
          rolcanlogin: true,
          rolsuper: false,
          rolbypassrls: false,
          rolinherit: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolconnlimit: want.limit,
        }),
      );
      expect(r.config).toEqual(
        expect.arrayContaining([
          `statement_timeout=${want.statement}`,
          `lock_timeout=${want.lock}`,
          "idle_in_transaction_session_timeout=30s",
        ]),
      );
    },
  );

  it("gives the migrator a limit of 2 and the idle limit", async () => {
    const r = await role(db, "hbc_ts_migrator");
    expect(r.rolconnlimit).toBe(2);
    expect(r.rolsuper).toBe(false);
    expect(r.config).toEqual(expect.arrayContaining(["idle_in_transaction_session_timeout=30s"]));
  });

  it("keeps the owner unable to sign in, not a superuser and without row-security bypass", async () => {
    const r = await role(db, "hbc_ts_owner");
    expect(r).toEqual(
      expect.objectContaining({ rolcanlogin: false, rolsuper: false, rolbypassrls: false }),
    );
  });

  it("lets the migrator reach the owner only through SET ROLE", async () => {
    const grant = await db.admin().query(`
      SELECT m.inherit_option, m.set_option FROM pg_auth_members m
      WHERE m.roleid = 'hbc_ts_owner'::regrole AND m.member = 'hbc_ts_migrator'::regrole`);
    expect(grant.rows).toEqual([{ inherit_option: false, set_option: true }]);
  });

  it("lets no role create in the test-set or public schema", async () => {
    for (const name of Object.keys(EXPECTED)) {
      const rights = await db.admin().query(
        `SELECT has_schema_privilege($1, 'test_set', 'CREATE') AS ts,
                has_schema_privilege($1, 'public', 'CREATE') AS pub`,
        [name],
      );
      expect(rights.rows[0]).toEqual({ ts: false, pub: false });
    }
  });
});
