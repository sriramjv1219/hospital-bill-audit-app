// session-privacy code-generation Step 19: feedback-insights on its owner schema
// `session_feedback_insights` (security-design sections 3 and 7; NFR7.3, NFR8.5), through the
// owner's `_app` and `_worker` roles on the throwaway server, as the store the profile picks
// outside the in-memory profiles. Synthetic sessions and values only; every password is made in the
// run by the session-privacy harness.
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import { createRateLimiter } from "@/units/feedback-insights/ratelimit/rateLimiter";
import { createSessionDataDeleter } from "@/units/feedback-insights/session/sessionDataDeleter";
import {
  createSessionFeedbackStore,
  feedbackSessionStore,
} from "@/units/feedback-insights/session/sessionFeedbackStore";
import type { FeedbackSessionConfig } from "@/units/feedback-insights/session/sessionStoreConfig";
import { createFeedbackSessionPool } from "@/units/feedback-insights/store/pg/pool";
import {
  createSpTestDatabase,
  describeDb,
  sqlState,
  type SpTestDatabase,
} from "../session-privacy/spDbHarness";

const clock = { now: () => Date.now() };

describeDb("feedback-insights on its owner schema", () => {
  let db: SpTestDatabase;
  const pools: { end(): Promise<void> }[] = [];

  beforeAll(async () => {
    db = await createSpTestDatabase();
  });
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    await db?.drop();
  });

  /** The store the `launch`-style profile builds, signed in as `process`'s owner role. */
  async function sessionsAs(process: "app" | "worker") {
    const login =
      process === "app" ? "session_feedback_insights_app" : "session_feedback_insights_worker";
    const pool = createFeedbackSessionPool({
      process,
      connectionString: await db.urlFor(login),
      profile: "test",
      connectWaitMs: 5_000,
    });
    if (!pool.ok) throw new Error(pool.error.reason);
    pools.push(pool.value);
    const config: FeedbackSessionConfig = {
      process,
      profile: "launch",
      inMemory: false,
      databaseUrl: "unused",
    };
    const store = feedbackSessionStore({ config, clock, pool: pool.value });
    if (!store.ok) throw new Error(store.error.reason);
    return createSessionFeedbackStore(store.value);
  }

  it("the app role writes a session's rating and the worker role reads the same row", async () => {
    const app = await sessionsAs("app");
    const worker = await sessionsAs("worker");
    const sessionId = newId("SessionId");
    const rating = { sessionId, findingId: newId("FindingId"), rating: "helpful" as const };
    const put = await app.ratings.putIfOpen(sessionId, rating.findingId, rating);
    expect(put.ok).toBe(true);
    const seen = await worker.ratings.list(sessionId);
    expect(seen.ok && seen.value).toEqual([rating]);
  });

  it("the rate limiter counts on the owner schema through the app role", async () => {
    const app = await sessionsAs("app");
    const limiter = createRateLimiter({ sessions: app, clock });
    const sessionId = newId("SessionId");
    for (let i = 0; i < 3; i += 1) expect((await limiter.check(sessionId)).ok).toBe(true);
    const counts = await app.rateCount.list(sessionId);
    expect(counts.ok && counts.value).toEqual([3]);
  });

  it("deletion through the worker role removes every row and refuses a later app write", async () => {
    const app = await sessionsAs("app");
    const worker = await sessionsAs("worker");
    const sessionId = newId("SessionId");
    await app.plan.putIfOpen(sessionId, "session", { sessionId, answer: "talk-to-billing-desk" });
    const deleter = createSessionDataDeleter({
      sessions: worker,
      guard: new LateWriteGuard(),
      clock,
    });
    expect(await deleter.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(await app.plan.find(sessionId, "session")).toEqual({ ok: true, value: undefined });
    const late = await app.plan.putIfOpen(sessionId, "session", {
      sessionId,
      answer: "pay-as-billed",
    });
    expect(late.ok ? "OK" : late.error.code).toBe("SESSION_INVALID");
    expect(await app.store.isClosed(sessionId)).toEqual({ ok: true, value: true });
  });

  it("neither owner role may run remove_expired() or touch session_privacy's tables", async () => {
    for (const login of [
      "session_feedback_insights_app",
      "session_feedback_insights_worker",
    ] as const) {
      const pool = await db.as(login);
      expect(await sqlState(pool, "SELECT session_feedback_insights.remove_expired()")).toBe(
        "42501",
      );
      expect(await sqlState(pool, "SELECT count(*) FROM session_privacy.session")).toBe("42501");
    }
    const sweeper = await db.as("session_privacy_worker");
    expect(await sqlState(sweeper, "SELECT session_feedback_insights.remove_expired()")).toBe("ok");
  });
});
