// Step 14: the shared port suite against PostgreSQL, the sweep claim taken once under SKIP LOCKED,
// the rate count racing a deletion (R-05), and the deadline wrapper cancelling work on the server
// (R-05). Synthetic sessions only; each test file has its own throwaway database.
import { newId } from "@/contracts/server/ids/newId";
import { Deadline } from "@/contracts/server/deadline";
import { inDeadlineTransaction } from "@/contracts/server/store/pgTransaction";
import type { SessionId } from "@/contracts/types/ids";
import { minuteStartOf } from "@/units/session-privacy/store/store";
import { storeContract, T0 } from "../../unit/session-privacy/store/storeContract";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

const MIN = 60_000;

describeDb("the PostgreSQL session store", () => {
  let db: SpTestDatabase;
  beforeAll(async () => {
    db = await createSpTestDatabase({ owner: false });
  });
  afterAll(async () => {
    await db?.drop();
  });

  describe("the shared port suite", () => {
    storeContract(async () => {
      const admin = db.admin();
      // Each test starts from empty tables.
      await admin.query(
        `TRUNCATE session_privacy.session, session_privacy.session_call_count,
         session_privacy.session_start_count, session_privacy.alert_state CASCADE`,
      );
      return {
        store: await db.store("session_privacy_worker", 4),
        cleanup: async () => undefined,
      };
    });
  });

  describe("races and deadlines", () => {
    // Each race starts from empty tables, so no ENDING session left by an earlier test is claimable.
    beforeEach(async () => {
      await db.admin().query(
        `TRUNCATE session_privacy.session, session_privacy.session_call_count,
           session_privacy.session_start_count, session_privacy.alert_state CASCADE`,
      );
    });

    it("gives one ENDING session to exactly one of many racing sweep slots (SKIP LOCKED)", async () => {
      const app = await db.store("session_privacy_app", 2);
      const sessionId = newId("SessionId");
      await app.createSession({ sessionId, now: T0, isProbe: false });
      await app.markEnding(sessionId, { reason: "idle", now: T0 });
      const slots = await Promise.all(
        Array.from({ length: 6 }, async () => db.store("session_privacy_worker", 1)),
      );
      const claims = await Promise.all(
        slots.map((store) =>
          store.claimNextForSweep({
            now: T0 + MIN,
            until: T0 + 3 * MIN,
            worked: [],
            dueTolerance: 5_000,
            neverAttemptedOnly: false,
          }),
        ),
      );
      const taken = claims.filter((c) => c.ok && c.value !== undefined);
      expect(taken).toHaveLength(1);
      expect(claims.every((c) => c.ok)).toBe(true);
    });

    it("answers a rate count racing a deletion either before it or with SESSION_INVALID (R-05)", async () => {
      const app = await db.store("session_privacy_app", 3);
      const worker = await db.store("session_privacy_worker", 1);
      const outcomes: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const sessionId = newId("SessionId");
        await app.createSession({ sessionId, now: T0, isProbe: false });
        const marked = await app.markEnding(sessionId, {
          reason: "discarded",
          now: T0,
          claimUntil: T0 + MIN,
        });
        const claim = marked.ok && marked.value.kind === "marked" ? marked.value.claim : undefined;
        if (!claim) throw new Error("no claim");
        const [counted, deleted] = await Promise.all([
          app.countRate(sessionId, minuteStartOf(T0)),
          worker.deleteOwnEntries(claim),
        ]);
        expect(deleted).toEqual({ ok: true, value: "deleted" });
        outcomes.push(counted.ok ? "counted" : counted.error.code);
        const left = await db
          .admin()
          .query(
            "SELECT count(*)::int AS n FROM session_privacy.session_rate_count WHERE session_id = $1",
            [sessionId],
          );
        expect(left.rows[0]?.n).toBe(0);
      }
      for (const outcome of outcomes) expect(["counted", "SESSION_INVALID"]).toContain(outcome);
    });

    it("cancels a statement on the server when the time left runs out (R-05)", async () => {
      const pool = await db.as("session_privacy_app", 1);
      const started = Date.now();
      const slow = await inDeadlineTransaction(pool, { deadline: Deadline.after(150) }, (tx) =>
        tx.query("SELECT pg_sleep(3)"),
      );
      expect(slow.ok ? "" : slow.error.code).toBe("STORE_UNAVAILABLE");
      expect(Date.now() - started).toBeLessThan(2_000);
      const active = await db
        .admin()
        .query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE query LIKE 'SELECT pg_sleep(3)%' AND state = 'active'",
        );
      expect(active.rows[0]?.n).toBe(0);
    });

    it("rolls back a two-statement transaction whose deadline passes between the statements", async () => {
      const pool = await db.as("session_privacy_app", 1);
      const sessionId: SessionId = newId("SessionId");
      const result = await inDeadlineTransaction(
        pool,
        { deadline: Deadline.after(300) },
        async (tx) => {
          await tx.query(
            "INSERT INTO session_privacy.session (session_id, created_at, last_activity_at) VALUES ($1, now(), now())",
            [sessionId],
          );
          await new Promise((resolve) => setTimeout(resolve, 400));
          await tx.query("UPDATE session_privacy.session SET revision = 1 WHERE session_id = $1", [
            sessionId,
          ]);
        },
      );
      expect(result.ok ? "" : result.error.code).toBe("STORE_UNAVAILABLE");
      const found = await db
        .admin()
        .query("SELECT 1 FROM session_privacy.session WHERE session_id = $1", [sessionId]);
      expect(found.rowCount).toBe(0);
    });

    it("keeps a session's writes apart from another's: one revision each, no cross-session wait", async () => {
      const app = await db.store("session_privacy_app", 5);
      const ids = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const sessionId = newId("SessionId");
          await app.createSession({ sessionId, now: T0, isProbe: false });
          return sessionId;
        }),
      );
      const written = await Promise.all(
        ids.map((id) => app.familyWrite(id, 0, { lastActivityAt: T0 + 1 })),
      );
      expect(written.every((w) => w.ok && w.value === "written")).toBe(true);
    });
  });
});
