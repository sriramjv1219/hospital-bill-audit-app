// Step 21: the per-session rate count in PostgreSQL (security-design section 3; NFR7.4): one
// statement per call on the database's clock, counted across two pools standing for two web
// processes. Synthetic session IDs only.
import { newId } from "@/contracts/server/ids/newId";
import { checkRate, RATE_LIMIT_PER_MINUTE } from "@/units/document-intake/store/rateCount";
import { createIntakePool, type IntakePool } from "@/units/document-intake/store/pg/pool";
import { PgRateCounter } from "@/units/document-intake/store/pg/rateCount";
import { createDiTestDatabase, describeDb, type DiTestDatabase } from "./diDbHarness";

jest.setTimeout(120_000);

describeDb("document-intake rate count in PostgreSQL", () => {
  let db: DiTestDatabase;
  const pools: IntakePool[] = [];

  async function webPool(): Promise<IntakePool> {
    const pool = createIntakePool("web", {
      connectionString: await db.urlFor("di_web"),
      allowPlainConnection: true,
    });
    if (!pool.ok) throw new Error(pool.error.reason);
    pools.push(pool.value);
    return pool.value;
  }

  beforeAll(async () => {
    db = await createDiTestDatabase();
  });

  afterAll(async () => {
    for (const p of pools.splice(0)) await p.pool.end();
    await db.drop();
  });

  it("counts one session's calls across two processes in one window", async () => {
    const a = new PgRateCounter(await webPool());
    const b = new PgRateCounter(await webPool());
    const session = newId("SessionId");
    expect(await a.count(session)).toBe(1);
    expect(await b.count(session)).toBe(2);
    expect(await a.count(newId("SessionId"))).toBe(1);
  });

  it("answers RATE_LIMITED on the 301st call of the window", async () => {
    const counter = new PgRateCounter(await webPool());
    const session = newId("SessionId");
    await db.admin().query(
      `INSERT INTO document_intake.intake_rate_count (session_id, window_start, count)
       VALUES ($1, date_trunc('minute', now()), $2)`,
      [session, RATE_LIMIT_PER_MINUTE - 1],
    );
    expect((await checkRate(counter, session)).ok).toBe(true);
    const over = await checkRate(counter, session);
    expect(!over.ok && over.error.code).toBe("RATE_LIMITED");
  });

  it("starts a new count in the next window", async () => {
    const counter = new PgRateCounter(await webPool());
    const session = newId("SessionId");
    await db.admin().query(
      `INSERT INTO document_intake.intake_rate_count (session_id, window_start, count)
       VALUES ($1, date_trunc('minute', now()) - interval '1 minute', 300)`,
      [session],
    );
    expect(await counter.count(session)).toBe(1);
  });

  it("answers STORE_UNAVAILABLE when the store cannot be reached", async () => {
    const pool = await webPool();
    await pool.pool.end();
    pools.splice(pools.indexOf(pool), 1);
    const answer = await checkRate(new PgRateCounter(pool), newId("SessionId"));
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
  });
});
