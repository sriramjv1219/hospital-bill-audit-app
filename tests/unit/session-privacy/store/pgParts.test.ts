// Step 13: the deadline wrapper with a fake `pg` client (R-05, R-17), the pool's checks, and the
// owner-schema template against the committed migration (CN-SP17). No database; synthetic values.
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Deadline, type DeadlineClock } from "@/contracts/server/deadline";
import { fail } from "@/contracts/server/errors/result";
import {
  ownerMigrationPlan,
  ownerSchemaMigrationSql,
  ownerSchemaRoles,
} from "@/contracts/server/store/ownerSchemaTemplate";
import {
  inDeadlineTransaction,
  isUnavailable,
  type PgClientLike,
  type PgPoolLike,
} from "@/contracts/server/store/pgTransaction";
import { PgGuardedSessionStore } from "@/contracts/server/store/pgGuardedSessionStore";
import { createSessionPool, SESSION_POOL_SIZES } from "@/units/session-privacy/store/pg/pool";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import { newId } from "@/contracts/server/ids/newId";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

interface Sent {
  readonly text: string;
  readonly values: readonly unknown[];
  readonly argCount: number;
}

/** A fake pool whose one client records every call and answers from `answer`. */
function fakePool(
  options: {
    version?: number;
    answer?: (text: string, values: readonly unknown[]) => unknown[] | Error;
    onQuery?: (text: string) => void;
    connectError?: Error;
  } = {},
) {
  const sent: Sent[] = [];
  const released: unknown[] = [];
  const client: PgClientLike = {
    async query(...args: unknown[]) {
      const [text, values = []] = args as [string, unknown[]];
      sent.push({ text, values, argCount: args.length });
      options.onQuery?.(text);
      if (text.includes("server_version_num"))
        return { rows: [{ v: options.version ?? 180_000 }], rowCount: 1 };
      const answer = options.answer?.(text, values) ?? [];
      if (answer instanceof Error) throw answer;
      return { rows: answer, rowCount: answer.length };
    },
    release(error?: Error | boolean) {
      released.push(error);
    },
  };
  const pool: PgPoolLike = {
    async connect() {
      if (options.connectError) throw options.connectError;
      return client;
    },
  };
  return { pool, sent, released };
}

/** A clock moved by hand. */
function handClock(start = 1_000) {
  let now = start;
  const clock: DeadlineClock = { now: () => now };
  return { clock, advance: (ms: number) => (now += ms) };
}

let logs: CapturedLogs;
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());

describe("the deadline wrapper (R-05)", () => {
  it("sets the time left before each statement and commits, with unnamed statements only", async () => {
    const { pool, sent, released } = fakePool();
    const t = handClock();
    const deadline = Deadline.after(5_000, t);
    const answer = await inDeadlineTransaction(pool, { deadline }, async (tx) => {
      await tx.query("SELECT 1 WHERE $1 = $1", ["a"]);
      t.advance(1_250);
      await tx.query("SELECT 2");
      return "done";
    });
    expect(answer).toEqual({ ok: true, value: "done" });
    const texts = sent.map((s) => s.text);
    expect(texts[0]).toBe("BEGIN");
    expect(texts.at(-1)).toBe("COMMIT");
    const configs = sent.filter((s) => s.text.includes("set_config"));
    expect(
      configs.map((s) => [
        s.text.includes("statement_timeout") ? "statement" : "transaction",
        s.values[0],
      ]),
    ).toEqual([
      ["transaction", "5000"],
      ["statement", "5000"],
      ["statement", "3750"],
    ]);
    expect(texts.indexOf("SELECT 1 WHERE $1 = $1")).toBe(texts.indexOf(configs[1]!.text) + 1);
    // Never a named statement: every call is query(text, values), never a config object.
    for (const s of sent) {
      expect(typeof s.text).toBe("string");
      expect(s.argCount).toBeLessThanOrEqual(2);
    }
    expect(released).toEqual([false]);
  });

  it("sets no transaction_timeout before PostgreSQL 17", async () => {
    const { pool, sent } = fakePool({ version: 160_004 });
    await inDeadlineTransaction(pool, {}, async (tx) => tx.query("SELECT 1"));
    expect(sent.some((s) => s.text.includes("transaction_timeout"))).toBe(false);
  });

  it("rolls back when the deadline passes before COMMIT, and between two statements", async () => {
    const t = handClock();
    const first = fakePool();
    const late = await inDeadlineTransaction(
      first.pool,
      { deadline: Deadline.after(100, t) },
      async (tx) => {
        await tx.query("UPDATE x SET y = 1");
        t.advance(100);
      },
    );
    expect(late.ok ? "" : late.error.code).toBe("STORE_UNAVAILABLE");
    expect(first.sent.map((s) => s.text)).toContain("ROLLBACK");
    expect(first.sent.map((s) => s.text)).not.toContain("COMMIT");
    const second = fakePool();
    const between = await inDeadlineTransaction(
      second.pool,
      { deadline: Deadline.after(100, t) },
      async (tx) => {
        await tx.query("UPDATE x SET y = 1");
        t.advance(100);
        await tx.query("UPDATE x SET y = 2");
      },
    );
    expect(between.ok ? "" : between.error.code).toBe("STORE_UNAVAILABLE");
    expect(second.sent.map((s) => s.text)).not.toContain("UPDATE x SET y = 2");
    expect(second.sent.map((s) => s.text)).toContain("ROLLBACK");
  });

  it("answers STORE_UNAVAILABLE for a cancelled statement or no connection, and INTERNAL otherwise", async () => {
    const cancelled = Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    });
    const timedOut = fakePool({ answer: (text) => (text.startsWith("UPDATE") ? cancelled : []) });
    const a = await inDeadlineTransaction(timedOut.pool, {}, (tx) =>
      tx.query("UPDATE x SET y = 1"),
    );
    expect(a.ok ? "" : a.error.code).toBe("STORE_UNAVAILABLE");
    const noConnection = fakePool({
      connectError: new Error("timeout exceeded when trying to connect"),
    });
    const b = await inDeadlineTransaction(noConnection.pool, {}, async () => 1);
    expect(b.ok ? "" : b.error.code).toBe("STORE_UNAVAILABLE");
    const refused = Object.assign(new Error("permission denied for table x"), { code: "42501" });
    const denied = fakePool({ answer: (text) => (text.startsWith("UPDATE") ? refused : []) });
    const c = await inDeadlineTransaction(denied.pool, {}, (tx) => tx.query("UPDATE x SET y = 1"));
    expect(c.ok ? "" : c.error.code).toBe("INTERNAL");
    expect(logs.raw()).not.toContain("permission denied");
    expect(isUnavailable(Object.assign(new Error("x"), { code: "08006" }))).toBe(true);
    expect(isUnavailable(Object.assign(new Error("x"), { code: "23505" }))).toBe(false);
    // A Node network error's own code is not a SQLSTATE: a refused connection is unavailable.
    const econnrefused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
      code: "ECONNREFUSED",
    });
    expect(isUnavailable(econnrefused)).toBe(true);
    // An error from another realm (not `instanceof Error` here) is read by its message too.
    expect(
      isUnavailable({ message: "connect ECONNREFUSED 127.0.0.1:1", code: "ECONNREFUSED" }),
    ).toBe(true);
    expect(isUnavailable(Object.assign(new Error("boom"), { code: "ERR_ASSERTION" }))).toBe(false);
  });

  it("lets the caller map a database error, and answers at once past the deadline", async () => {
    const fk = Object.assign(new Error("insert or update violates foreign key"), { code: "23503" });
    const { pool, sent } = fakePool({ answer: (text) => (text.startsWith("INSERT") ? fk : []) });
    const mapped = await inDeadlineTransaction(
      pool,
      {
        mapError: (e) =>
          (e as { code?: string }).code === "23503" ? fail("SESSION_INVALID", "gone") : undefined,
      },
      (tx) => tx.query("INSERT INTO x VALUES (1)"),
    );
    expect(mapped.ok ? "" : mapped.error.code).toBe("SESSION_INVALID");
    const before = sent.length;
    const past = await inDeadlineTransaction(pool, { deadline: Deadline.after(0) }, async () => 1);
    expect(past.ok ? "" : past.error.code).toBe("STORE_UNAVAILABLE");
    expect(sent.length).toBe(before);
  });
});

describe("the deadline wrapper when the server ends the connection (25P04)", () => {
  it("listens for the client's error event, answers STORE_UNAVAILABLE and destroys the client", async () => {
    const { pool, released } = fakePool({
      answer: (text) => {
        if (text.startsWith("INSERT")) {
          // The server ends the connection mid-transaction: an error event, then a failed statement.
          emit?.(new Error("terminating connection due to transaction timeout"));
          return Object.assign(new Error("terminating connection"), { code: "25P04" });
        }
        if (text === "ROLLBACK") return new Error("Connection terminated unexpectedly");
        return [];
      },
    });
    let emit: ((error: Error) => void) | undefined;
    const removed: string[] = [];
    const client = await pool.connect();
    Object.assign(client, {
      on: (_event: "error", listener: (error: Error) => void) => (emit = listener),
      removeListener: (event: "error") => removed.push(event),
    });
    const result = await inDeadlineTransaction(pool, { defaultLimitMs: 1_000 }, async (tx) => {
      await tx.query("INSERT INTO t VALUES ($1)", ["synthetic"]);
    });
    expect(result.ok ? "" : result.error.code).toBe("STORE_UNAVAILABLE");
    expect(released).toEqual([true]);
    expect(removed).toEqual(["error"]);
    expect(isUnavailable(Object.assign(new Error("x"), { code: "25P04" }))).toBe(true);
  });

  it("destroys the client after an error event even when the statements then succeed", async () => {
    let emit: ((error: Error) => void) | undefined;
    const { pool, released } = fakePool({
      answer: (text) => {
        if (text.startsWith("SELECT 1")) emit?.(new Error("connection reset"));
        return [];
      },
    });
    const client = await pool.connect();
    Object.assign(client, {
      on: (_event: "error", listener: (error: Error) => void) => (emit = listener),
      removeListener: () => undefined,
    });
    const result = await inDeadlineTransaction(pool, {}, async (tx) => tx.query("SELECT 1"));
    expect(result.ok).toBe(true);
    expect(released).toEqual([true]);
  });
});

describe("the stores' statements (R-17)", () => {
  it("send every session-store value as a bound parameter, never in the text", async () => {
    const { pool, sent } = fakePool({ answer: () => [] });
    const store = new PgSessionStore({ pool: { role: "session_privacy_app", pool } });
    const sessionId = newId("SessionId");
    await store.createSession({ sessionId, now: Date.UTC(2026, 11, 27), isProbe: false });
    await store.readSession(sessionId);
    await store.countRate(sessionId, Date.UTC(2026, 11, 27));
    await store.claimNextForSweep({
      now: Date.UTC(2026, 11, 27),
      until: Date.UTC(2026, 11, 27, 0, 2),
      worked: [sessionId],
      dueTolerance: 5_000,
      neverAttemptedOnly: false,
    });
    for (const s of sent) expect(s.text).not.toContain(sessionId);
    expect(sent.some((s) => s.values.includes(sessionId))).toBe(true);
    expect(sent.some((s) => s.text.includes("FOR UPDATE SKIP LOCKED"))).toBe(true);
    expect(sent.some((s) => s.text.includes("make_interval(secs =>"))).toBe(true);
  });

  it("send only bound parameters from every port method, and map the store's errors", async () => {
    const { pool, sent } = fakePool({ answer: () => [] });
    const store = new PgSessionStore({ pool: { role: "session_privacy_worker", pool } });
    const sessionId = newId("SessionId");
    const now = Date.UTC(2026, 11, 27, 9);
    const claim = { sessionId, token: 7 };
    // An empty answer is a missing row; each method answers a result, never throws.
    const results = await Promise.all([
      store.familyWrite(sessionId, 0, { lastActivityAt: now }),
      store.markIdleSkipped(sessionId, now),
      store.selectIdleDue({ activeBefore: now, limit: 10 }),
      store.markEnding(sessionId, { reason: "idle", now, claimUntil: now + 120_000 }),
      store.claimForRequest(sessionId, { now, until: now + 120_000 }),
      store.endingWrite(
        claim,
        { cancelAttempts: 1, nextAttemptAt: now + 1_000 },
        { release: true },
      ),
      store.countOwnerAttempt(claim, "feedback-insights", { now, renewUntil: now + 120_000 }),
      store.confirmOwner(sessionId, "feedback-insights"),
      store.flagOwnerAlerted(sessionId, "feedback-insights"),
      store.flagCancelAlerted(sessionId),
      store.requestDiscard(sessionId, now),
      store.deleteOwnEntries(claim),
      store.addCall(now, true),
      store.addStart(now),
      store.takeCalls(now),
      store.sumStarts(now),
      store.removeStartsBefore(now),
      store.alertDue("session-privacy.start-surge", { now, minGapMs: 600_000 }),
      store.countSessions(now),
    ]);
    expect(results).toHaveLength(19);
    for (const r of results) expect(typeof r.ok).toBe("boolean");
    for (const s of sent) {
      expect(s.text).not.toContain(sessionId);
      expect(s.text).not.toMatch(/'\d{4}-\d{2}-\d{2}T/);
    }
    expect(sent.filter((s) => s.values.includes(sessionId)).length).toBeGreaterThan(10);

    const refusing = (code: string) =>
      new PgSessionStore({
        pool: {
          role: "session_privacy_app",
          pool: fakePool({
            answer: (text) =>
              text.startsWith("INSERT") ? Object.assign(new Error("refused"), { code }) : [],
          }).pool,
        },
      });
    expect(await refusing("23503").countRate(sessionId, now)).toMatchObject({
      ok: false,
      error: { code: "SESSION_INVALID" },
    });
    expect(await refusing("23505").createSession({ sessionId, now, isProbe: false })).toMatchObject(
      { ok: false, error: { code: "INTERNAL" } },
    );
    expect(await refusing("57014").countRate(sessionId, now)).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
  });

  it("take the guarded store's advisory locks shared for writes and exclusive for closing", async () => {
    const { pool, sent } = fakePool({ answer: () => [] });
    const store = new PgGuardedSessionStore({
      owner: "feedback-insights",
      schema: "session_feedback_insights",
      pool,
    });
    const sessionId = newId("SessionId");
    const flags = store.entity("InterestClickFlag", z.boolean());
    await flags.putIfOpen(sessionId, "k", true);
    await store.markClosed(sessionId, { now: Date.UTC(2026, 11, 27) });
    const locks = sent.filter((s) => s.text.includes("advisory")).map((s) => s.text);
    expect(locks[0]).toContain("pg_advisory_xact_lock_shared");
    expect(locks[1]).toContain("pg_advisory_xact_lock(");
    expect(sent.find((s) => s.text.includes("advisory"))?.values).toEqual([
      `feedback-insights:${sessionId}`,
    ]);
    expect(() => store.entity("Session", z.string())).toThrow("not a session-keyed entity");
  });
});

describe("the pool (NFR7.1)", () => {
  it("refuses a connection without verified TLS, a bad URL and an oversized pool", () => {
    const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);
    expect(
      code(createSessionPool("session_privacy_app", { connectionString: "postgres://a@h/db" })),
    ).toBe("VALIDATION_FAILED");
    expect(code(createSessionPool("session_privacy_app", { connectionString: "not a url" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      code(
        createSessionPool("session_privacy_app", {
          connectionString: "mysql://a@h/db?sslmode=verify-full",
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        createSessionPool("session_privacy_app", {
          connectionString: "postgres://a@h/db?sslmode=verify-full",
          max: SESSION_POOL_SIZES.session_privacy_app + 1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    const made = createSessionPool("session_privacy_worker", {
      connectionString: "postgres://a@h/db?sslmode=verify-full",
    });
    expect(made.ok && made.value.pool.options.max).toBe(12);
    if (made.ok) void made.value.pool.end();
  });
});

describe("the owner-schema template (CN-SP17)", () => {
  it("matches the committed feedback-insights owner migration", () => {
    const committed = readFileSync(
      path.join(process.cwd(), "migrations", "session-feedback-insights", "0001_owner_schema.sql"),
      "utf8",
    );
    expect(committed).toBe(ownerSchemaMigrationSql("session_feedback_insights"));
  });

  it("sets no password, grants remove_expired to the sweep only, and refuses an odd schema name", () => {
    const sql = ownerSchemaMigrationSql("session_feedback_insights");
    const statements = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(statements).not.toMatch(/PASSWORD/i);
    expect(sql).toContain(
      "SECURITY DEFINER SET search_path = pg_catalog, session_feedback_insights, pg_temp",
    );
    expect(sql).toContain(
      "REVOKE EXECUTE ON FUNCTION session_feedback_insights.remove_expired() FROM PUBLIC",
    );
    expect(sql.match(/GRANT EXECUTE/g)).toHaveLength(1);
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION session_feedback_insights.remove_expired() TO session_privacy_worker;",
    );
    expect(sql).toContain("CONNECTION LIMIT 8");
    expect(sql).toContain("CONNECTION LIMIT 17");
    expect(ownerSchemaRoles("session_feedback_insights").app).toBe("session_feedback_insights_app");
    expect(ownerMigrationPlan("session_feedback_insights", "fi").ownerRole).toBe(
      "session_feedback_insights_owner",
    );
    for (const bad of ["feedback", "session_x; DROP", "session_A"]) {
      expect(() => ownerSchemaMigrationSql(bad)).toThrow();
    }
  });
});
