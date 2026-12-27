// Step 14: the PostgreSQL GuardedSessionStore (security-design section 3; CN-SP17; R-03, R-07): the
// behaviours of the in-memory store's suite, a close waiting for a write under way from a second
// connection, seq order, expired rows ignored on read, remove_expired() capped and answering only a
// count, live markers surviving. Synthetic values only.
import { Pool } from "pg";
import { z } from "zod";
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { GUARDED_MARKER_TTL_MS } from "@/contracts/server/store/guardedSessionStore";
import { PgGuardedSessionStore } from "@/contracts/server/store/pgGuardedSessionStore";
import { REMOVE_EXPIRED_MAX } from "@/contracts/server/store/ownerSchemaTemplate";
import { createSpTestDatabase, describeDb, OWNER_SCHEMA, type SpTestDatabase } from "./spDbHarness";

const HOUR = 60 * 60 * 1000;
const Value = z.strictObject({ n: z.int() });

describeDb("the PostgreSQL GuardedSessionStore", () => {
  let db: SpTestDatabase;
  let pool: Pool;
  const make = (p: Pool = pool) =>
    new PgGuardedSessionStore({ owner: "feedback-insights", schema: OWNER_SCHEMA, pool: p });
  beforeAll(async () => {
    db = await createSpTestDatabase();
    pool = await db.as("session_feedback_insights_app", 4);
  });
  afterAll(async () => {
    await db?.drop();
  });

  const parts = (p?: Pool) => {
    const store = make(p);
    return {
      store,
      ratings: store.entity("FindingRating", Value),
      counter: store.entity("FeedbackRateCount", z.int().min(1)),
    };
  };

  it("writes and reads while open, and refuses every write after markClosed", async () => {
    const { store, ratings, counter } = parts();
    const session = newId("SessionId");
    expect(await ratings.putIfOpen(session, "a", { n: 1 })).toEqual({ ok: true, value: undefined });
    expect(await ratings.find(session, "a")).toEqual({ ok: true, value: { n: 1 } });
    expect((await store.markClosed(session, { now: Date.now() })).ok).toBe(true);
    const refused = [
      await ratings.putIfOpen(session, "b", { n: 2 }),
      await ratings.insertIfAbsentIfOpen(session, "c", { n: 3 }),
      await counter.incrementIfOpen(session, "w", { expiresAt: Date.now() + HOUR }),
      await ratings.removeIfOpen(session, "a"),
    ];
    for (const r of refused) expect(r.ok ? "" : r.error.code).toBe("SESSION_INVALID");
    expect(await ratings.list(session)).toEqual({ ok: true, value: [{ n: 1 }] });
  });

  it("refuses a write through a second connection pool once closed (a second process)", async () => {
    const second = await db.as("session_feedback_insights_worker", 1);
    const first = parts();
    const other = parts(second);
    const session = newId("SessionId");
    await first.store.markClosed(session, { now: Date.now() });
    expect(await other.store.isClosed(session)).toEqual({ ok: true, value: true });
    const late = await other.ratings.putIfOpen(session, "a", { n: 1 });
    expect(late.ok ? "" : late.error.code).toBe("SESSION_INVALID");
  });

  it("keeps the first closedAt and moves only the expiry; deleteSession leaves only the marker", async () => {
    const { store, ratings } = parts();
    const session = newId("SessionId");
    const t0 = Date.now();
    await ratings.putIfOpen(session, "a", { n: 1 });
    await store.markClosed(session, { now: t0 });
    await store.deleteSession(session, { now: t0 + HOUR });
    const admin = db.admin();
    const marker = await admin.query<{ closed_at: Date; expires_at: Date }>(
      `SELECT closed_at, expires_at FROM ${OWNER_SCHEMA}.closed_session WHERE session_id = $1`,
      [session],
    );
    expect(marker.rows[0]?.closed_at.getTime()).toBe(t0);
    expect(marker.rows[0]?.expires_at.getTime()).toBe(t0 + HOUR + GUARDED_MARKER_TTL_MS);
    const rows = await admin.query(
      `SELECT 1 FROM ${OWNER_SCHEMA}.guarded_row WHERE session_id = $1`,
      [session],
    );
    expect(rows.rowCount).toBe(0);
    const fresh = newId("SessionId");
    await store.deleteSession(fresh, { now: t0 });
    expect(await store.isClosed(fresh)).toEqual({ ok: true, value: true });
  });

  it("counts 1, 2, 3, restarts an expired counter from 0 and checks the value's schema", async () => {
    const { counter } = parts();
    const session = newId("SessionId");
    const live = Date.now() + HOUR;
    expect(await counter.incrementIfOpen(session, "w", { expiresAt: live })).toEqual({
      ok: true,
      value: 1,
    });
    expect(await counter.incrementIfOpen(session, "w", { expiresAt: live })).toEqual({
      ok: true,
      value: 2,
    });
    expect(await counter.incrementIfOpen(session, "w", { expiresAt: Date.now() - 1 })).toEqual({
      ok: true,
      value: 3,
    });
    // The counter is now expired: it is absent on read and counts again from 0.
    expect(await counter.find(session, "w")).toEqual({ ok: true, value: undefined });
    expect(await counter.incrementIfOpen(session, "w", { expiresAt: live })).toEqual({
      ok: true,
      value: 1,
    });
    const { ratings } = parts();
    const bad = await ratings.putIfOpen(session, "x", { n: 1.5 } as never);
    expect(bad.ok ? "" : bad.error.code).toBe("VALIDATION_FAILED");
    const badId = await ratings.find("ses_bad" as SessionId, "x");
    expect(badId.ok ? "" : badId.error.code).toBe("VALIDATION_FAILED");
  });

  it("answers the first stored value to two racing insertIfAbsentIfOpen calls, only one inserted", async () => {
    const second = await db.as("session_feedback_insights_app", 1);
    const a = parts();
    const b = parts(second);
    const session = newId("SessionId");
    const [x, y] = await Promise.all([
      a.ratings.insertIfAbsentIfOpen(session, "k", { n: 1 }),
      b.ratings.insertIfAbsentIfOpen(session, "k", { n: 2 }),
    ]);
    const answers = [x, y].map((r) => (r.ok ? r.value : undefined));
    expect(answers.filter((r) => r?.inserted)).toHaveLength(1);
    expect(answers[0]?.value).toEqual(answers[1]?.value);
  });

  it("lists in seq order, ignores expired rows on read and never reaches another session", async () => {
    const { ratings } = parts();
    const session = newId("SessionId");
    for (const key of ["c", "a", "b"])
      await ratings.putIfOpen(session, key, { n: key.charCodeAt(0) });
    expect(await ratings.list(session)).toEqual({
      ok: true,
      value: [{ n: 99 }, { n: 97 }, { n: 98 }],
    });
    const ownerApp = await db.as("session_feedback_insights_app", 1);
    await ownerApp.query(
      `UPDATE ${OWNER_SCHEMA}.guarded_row SET expires_at = now() - interval '1 second'
       WHERE session_id = $1 AND key = 'a'`,
      [session],
    );
    expect(await ratings.find(session, "a")).toEqual({ ok: true, value: undefined });
    expect(await ratings.list(session)).toEqual({ ok: true, value: [{ n: 99 }, { n: 98 }] });
    expect(await ratings.list(newId("SessionId"))).toEqual({ ok: true, value: [] });
    expect(await ratings.removeIfOpen(session, "c")).toEqual({
      ok: true,
      value: { removed: true },
    });
    expect(await ratings.removeIfOpen(session, "c")).toEqual({
      ok: true,
      value: { removed: false },
    });
  });

  it("makes a close wait for a write under way on another connection; every later write sees the marker", async () => {
    const holder = new Pool({
      connectionString: await db.urlFor("session_feedback_insights_app"),
      max: 1,
    });
    holder.on("error", () => undefined);
    const session = newId("SessionId");
    const client = await holder.connect();
    try {
      await client.query("BEGIN");
      // A write under way: it holds the shared lock and has not committed yet.
      await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
        `feedback-insights:${session}`,
      ]);
      await client.query(
        `INSERT INTO ${OWNER_SCHEMA}.guarded_row (entity, session_id, key, value) VALUES ('FindingRating', $1, 'w', '{"n":7}')`,
        [session],
      );
      const { store, ratings } = parts();
      let closed = false;
      const closing = store.markClosed(session, { now: Date.now() }).then((r) => {
        closed = true;
        return r;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(closed).toBe(false);
      await client.query("COMMIT");
      expect((await closing).ok).toBe(true);
      const late = await ratings.putIfOpen(session, "later", { n: 8 });
      expect(late.ok ? "" : late.error.code).toBe("SESSION_INVALID");
      expect(await ratings.find(session, "w")).toEqual({ ok: true, value: { n: 7 } });
    } finally {
      client.release();
      await holder.end();
    }
  });

  it("answers STORE_UNAVAILABLE at the deadline and does not apply the write", async () => {
    const holder = new Pool({
      connectionString: await db.urlFor("session_feedback_insights_app"),
      max: 1,
    });
    holder.on("error", () => undefined);
    const session = newId("SessionId");
    const client = await holder.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `feedback-insights:${session}`,
      ]);
      const { ratings } = parts();
      const waited = await ratings.putIfOpen(session, "a", { n: 1 }, { deadlineMs: 200 });
      expect(waited.ok ? "" : waited.error.code).toBe("STORE_UNAVAILABLE");
      await client.query("COMMIT");
      expect(await ratings.find(session, "a")).toEqual({ ok: true, value: undefined });
    } finally {
      client.release();
      await holder.end();
    }
  });

  it("removes at most 1,000 expired rows a call, answers only a count, and keeps live markers", async () => {
    const admin = db.admin();
    await admin.query(`TRUNCATE ${OWNER_SCHEMA}.guarded_row, ${OWNER_SCHEMA}.closed_session`);
    const ownerApp = await db.as("session_feedback_insights_app", 1);
    await ownerApp.query(
      `INSERT INTO ${OWNER_SCHEMA}.guarded_row (entity, session_id, key, value, expires_at)
       SELECT 'FeedbackRateCount', 'ses_' || lpad(i::text, 22, 'A'), 'w', '1', now() - interval '1 minute'
       FROM generate_series(1, 700) AS i`,
    );
    await ownerApp.query(
      `INSERT INTO ${OWNER_SCHEMA}.closed_session (session_id, closed_at, expires_at)
       SELECT 'ses_' || lpad(i::text, 22, 'B'), now() - interval '2 days', now() - interval '1 day'
       FROM generate_series(1, 600) AS i`,
    );
    const live = newId("SessionId");
    await make().markClosed(live, { now: Date.now() });
    const worker = await db.as("session_privacy_worker", 1);
    const first = await worker.query(`SELECT ${OWNER_SCHEMA}.remove_expired() AS removed`);
    expect(Object.keys(first.rows[0] ?? {})).toEqual(["removed"]);
    expect(first.rows[0]?.removed).toBe(REMOVE_EXPIRED_MAX);
    const second = await worker.query(`SELECT ${OWNER_SCHEMA}.remove_expired() AS removed`);
    expect(second.rows[0]?.removed).toBe(300);
    expect(await make().isClosed(live)).toEqual({ ok: true, value: true });
  });

  it("refuses an entity name that is not one of the owner's", () => {
    expect(() => make().entity("Session", z.string())).toThrow("not a session-keyed entity");
  });
});
