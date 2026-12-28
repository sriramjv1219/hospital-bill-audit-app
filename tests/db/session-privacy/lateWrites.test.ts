// Step 40: late writes across two processes (BR6.4, BR6.5; NFR7.8; security-design section 3;
// contracts BR5.9, CN-6). The app process keeps writing a session's feedback-insights row on the
// owner schema `session_feedback_insights` (its `_app` role) while a worker process ends the session
// and runs feedback-insights' real deletion there (its `_worker` role): the closed marker is written
// first, so no write under way or after it leaves a row. Synthetic sessions and values only.
import type { SessionId } from "@/contracts/types/ids";
import { describeDb } from "./spDbHarness";
import { createProcessHarness, scaled, waitFor, type ProcessHarness } from "./processHarness";

jest.setTimeout(Math.max(120_000, scaled(1_200_000)));

describeDb("late writes to an owner across two processes (Step 40)", () => {
  let h: ProcessHarness;
  beforeAll(async () => {
    h = await createProcessHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("a session deleted while feedback-insights writes are under way leaves no row in its owner schema", async () => {
    const app = await h.app("app-fi", { realFeedbackInsights: true });
    const worker = await h.worker("w-fi", { realFeedbackInsights: true });
    const sessionId = await app.command<SessionId>("ready");
    expect(await app.command("fiWrite", sessionId)).toBe("written");
    await app.command("idleEnd", sessionId);
    // The app keeps writing, as a request under way would, until the store refuses it.
    const answers: string[] = [];
    let writing = true;
    const writes = (async () => {
      while (writing) answers.push(await app.command<string>("fiWrite", sessionId));
    })();
    await waitFor("writes under way", () => answers.length >= 3, scaled(100_000));
    await worker.command("sweep");
    await waitFor(
      "a write refused by the closed marker",
      () => answers.at(-1) === "SESSION_INVALID",
      scaled(100_000),
    );
    writing = false;
    await writes;
    expect((await h.row(sessionId)).state).toBe("ENDED");
    const rows = await h.admin.query(
      "SELECT count(*)::int AS n FROM session_feedback_insights.guarded_row WHERE session_id = $1",
      [sessionId],
    );
    expect(rows.rows[0].n).toBe(0);
    const marker = await h.admin.query(
      "SELECT count(*)::int AS n FROM session_feedback_insights.closed_session WHERE session_id = $1",
      [sessionId],
    );
    expect(marker.rows[0].n).toBe(1);
    // Every write after the deletion is refused; none landed after the marker.
    expect(await app.command("fiWrite", sessionId)).toBe("SESSION_INVALID");
    expect(answers.every((a) => a === "written" || a === "SESSION_INVALID")).toBe(true);
    expect(answers.slice(answers.indexOf("SESSION_INVALID"))).not.toContain("written");
  });

  // Known gaps (reported for Build and Test; no other unit's store is built here). These owners do
  // not keep their session rows on the shared GuardedSessionStore, so they have no shared-store
  // closed marker yet: each keeps its own late-write rule in its own store, and bill-analysis' and
  // findings-report's stores are in memory until they are chosen. Their two-process late-write check
  // comes with their move to an owner schema on the session server (scalability-design section 6).
  it.todo(
    "known gap: document-intake has no shared-store closed marker yet; its two-process late-write check comes with its owner schema",
  );
  it.todo(
    "known gap: bill-analysis has no shared-store closed marker yet (its store is not chosen); checked with its owner schema",
  );
  it.todo(
    "known gap: case-processing has no shared-store closed marker yet (its own late-write test is tests/db/case-processing/lateWrites.test.ts)",
  );
  it.todo(
    "known gap: findings-report has no shared-store closed marker yet (its store is not chosen); checked with its owner schema",
  );
});
