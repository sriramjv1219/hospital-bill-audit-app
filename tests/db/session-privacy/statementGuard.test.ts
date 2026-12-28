// Step 39: the pooler pass's statement guard (NFR Design R-17; NFR14.7). A named statement or a
// session-scoped feature fails the test that uses it, before it reaches the server; the statements
// the session stores do use (unnamed, transaction-scoped) pass. Runs in the direct pass and, with
// `SESSION_PRIVACY_TEST_VIA_POOLER=1`, through the throwaway pooler. Synthetic values only.
import { armStatementGuard, PoolerUnsafeQuery, refusedBecause, VIA_POOLER } from "./statementGuard";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

describe("the statement guard's rules", () => {
  it.each([
    [{ name: "p1", text: "SELECT 1" }, "a named statement"],
    ["SET search_path TO public", "a session SET"],
    ["  set statement_timeout = 10", "a session SET"],
    ["RESET ALL", "a session RESET"],
    ["SELECT pg_advisory_lock(1)", "a session advisory lock"],
    ["SELECT pg_try_advisory_lock_shared(1)", "a session advisory lock"],
    ["LISTEN sessions", "LISTEN or NOTIFY"],
    ["NOTIFY sessions", "LISTEN or NOTIFY"],
    ["CREATE TEMP TABLE t (n int)", "a temporary table"],
    ["CREATE LOCAL TEMPORARY TABLE t (n int)", "a temporary table"],
    ["PREPARE q AS SELECT 1", "a prepared statement"],
    ["DECLARE c CURSOR WITH HOLD FOR SELECT 1", "a WITH HOLD cursor"],
    ["SELECT set_config('app.x', 'y', false)", "a session set_config"],
  ])("refuses %p", (query, reason) => {
    expect(refusedBecause(query)).toBe(reason);
  });

  it.each([
    "SET LOCAL statement_timeout = 1000",
    "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
    "SET CONSTRAINTS ALL DEFERRED",
    "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    "SELECT pg_advisory_xact_lock_shared(1)",
    "SELECT set_config('app.x', 'y', true)",
    "BEGIN",
    "COMMIT",
  ])("allows %p", (query) => {
    expect(refusedBecause(query)).toBeUndefined();
    expect(refusedBecause({ text: query, values: [] })).toBeUndefined();
  });
});

describeDb(`the statement guard on a role pool${VIA_POOLER ? " (through the pooler)" : ""}`, () => {
  let db: SpTestDatabase;
  beforeAll(async () => {
    db = await createSpTestDatabase({ owner: false });
  });
  afterAll(async () => {
    await db?.drop();
  });

  it("fails a named statement and a session SET on the pool and on a checked-out client", async () => {
    const pool = armStatementGuard(await db.as("session_privacy_app", 1));
    await expect(pool.query({ name: "named", text: "SELECT 1" })).rejects.toBeInstanceOf(
      PoolerUnsafeQuery,
    );
    const client = await pool.connect();
    try {
      await expect(client.query("SET statement_timeout = 10")).rejects.toBeInstanceOf(
        PoolerUnsafeQuery,
      );
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = 1000");
      const { rows } = await client.query<{ n: number }>("SELECT $1::int AS n", [7]);
      expect(rows).toEqual([{ n: 7 }]);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  });

  it("is armed on every role pool and store of the pooler pass", async () => {
    const pool = await db.as("session_privacy_app", 1);
    const named = pool.query({ name: "named-2", text: "SELECT 1" });
    if (VIA_POOLER) await expect(named).rejects.toBeInstanceOf(PoolerUnsafeQuery);
    else await expect(named).resolves.toBeDefined();
  });
});
