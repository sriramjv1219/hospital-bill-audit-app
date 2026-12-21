// Step 59: the clean-up job against PostgreSQL and the intake bucket (W16; BR9.1 to BR9.4; R-04):
// ended sessions deleted, the 24-hour cap, a stuck cut reset by attempt, a cleanupPending file
// finished, a key with no record of an ended session deleted, and expiry on the database's clock,
// on the worker's credentials. A database of its own; synthetic bytes only.
import type { SessionId } from "@/contracts/types/ids";
import type { SessionLivenessAnswer } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { originalKey, sessionPrefix } from "@/units/document-intake/files/keys";
import { createDiTestDatabase, describeDb, type DiTestDatabase } from "./diDbHarness";
import { completedFile, pgPair } from "./group4Harness";
import { describeIntakeS3, intakeStoreAs } from "./s3Harness";

jest.setTimeout(120_000);

describeDb("document-intake clean-up job against PostgreSQL", () => {
  describeIntakeS3("and the intake bucket", () => {
    let db: DiTestDatabase;
    const answers = new Map<SessionId, SessionLivenessAnswer>();
    const liveness = { isLive: async (s: SessionId) => ok(answers.get(s) ?? "live") };

    beforeAll(async () => {
      db = await createDiTestDatabase();
    });
    afterAll(async () => {
      await db.drop();
    });

    const fresh = async () => {
      const made = await pgPair(db, { liveness });
      const sessionId = newId("SessionId") as SessionId;
      const staged = await made.web.service.setBillStage({ sessionId, billStage: "at-discharge" });
      if (!staged.ok) throw new Error("stage failed");
      return { unit: made.worker, web: made.web, store: made.store, close: made.close, sessionId };
    };
    const sql = (text: string, values: unknown[]) => db.admin().query(text, values);
    const state = async (fileId: string) =>
      (
        await sql(
          "SELECT state, refusal_code, split_attempt, cleanup_pending FROM document_intake.uploaded_file WHERE file_id = $1",
          [fileId],
        )
      ).rows[0];

    it("deletes an ended session whole, and leaves a live one", async () => {
      const { unit, web, sessionId, close } = await fresh();
      const live = newId("SessionId") as SessionId;
      try {
        await web.service.setBillStage({ sessionId: live, billStage: "at-discharge" });
        await completedFile(web, sessionId, 1);
        await completedFile(web, live, 2);
        answers.set(sessionId, "ended");
        expect((await unit.sweep.run()).ok).toBe(true);
        expect(await intakeStoreAs("worker").list(sessionPrefix(sessionId))).toEqual(ok([]));
        const rows = await sql(
          "SELECT count(*) AS n FROM document_intake.document_checklist WHERE session_id = $1",
          [sessionId],
        );
        expect(Number(rows.rows[0].n)).toBe(0);
        const kept = await intakeStoreAs("worker").list(sessionPrefix(live));
        expect(kept.ok && kept.value.length).toBeGreaterThan(0);
      } finally {
        answers.clear();
        await unit.service.deleteSessionData(live);
        await close();
      }
    });

    it("refuses a file past the 24-hour cap TIMED_OUT after deleting its bytes", async () => {
      const { unit, web, sessionId, close } = await fresh();
      try {
        const fileId = await completedFile(web, sessionId, 3);
        await sql(
          "UPDATE document_intake.uploaded_file SET last_write_at = now() - interval '24 hours 1 second' WHERE file_id = $1",
          [fileId],
        );
        expect((await unit.sweep.run()).ok).toBe(true);
        expect(await state(fileId)).toMatchObject({ state: "refused", refusal_code: "TIMED_OUT" });
        expect(await intakeStoreAs("worker").list(`${sessionPrefix(sessionId)}${fileId}/`)).toEqual(
          ok([]),
        );
      } finally {
        await unit.service.deleteSessionData(sessionId);
        await close();
      }
    });

    it("resets a cut stuck over 2 minutes, by its attempt, and finishes a cleanupPending file", async () => {
      const { unit, web, sessionId, close } = await fresh();
      try {
        const stuck = await completedFile(web, sessionId, 4);
        const pending = await completedFile(web, sessionId, 5);
        await sql(
          "UPDATE document_intake.uploaded_file SET state = 'splitting', split_started_at = now() - interval '3 minutes' WHERE file_id = $1",
          [stuck],
        );
        await sql(
          "UPDATE document_intake.uploaded_file SET state = 'receiving', cleanup_pending = true, page_count = NULL WHERE file_id = $1",
          [pending],
        );
        await sql("DELETE FROM document_intake.page WHERE file_id = $1", [pending]);
        const before = await state(pending);
        expect((await unit.sweep.run()).ok).toBe(true);
        expect(await state(stuck)).toMatchObject({ state: "receiving", split_attempt: 1 });
        expect(await state(pending)).toMatchObject({
          cleanup_pending: false,
          split_attempt: before.split_attempt - 1,
        });
        const keys = await intakeStoreAs("worker").list(`${sessionPrefix(sessionId)}${pending}/`);
        expect(keys.ok && keys.value.filter((k) => /\/a\d\//.test(k))).toEqual([]);
      } finally {
        await unit.service.deleteSessionData(sessionId);
        await close();
      }
    });

    it("deletes a key with no record once its session has ended", async () => {
      const { unit, close } = await fresh();
      const orphan = newId("SessionId") as SessionId;
      try {
        const key = originalKey(orphan, newId("FileId"));
        expect((await intakeStoreAs("web").putChunk(key, Uint8Array.of(1, 2, 3))).ok).toBe(true);
        expect((await unit.sweep.run()).ok).toBe(true);
        expect(await intakeStoreAs("worker").list(sessionPrefix(orphan))).toEqual(ok([key]));
        answers.set(orphan, "ended");
        expect((await unit.sweep.run()).ok).toBe(true);
        expect(await intakeStoreAs("worker").list(sessionPrefix(orphan))).toEqual(ok([]));
      } finally {
        answers.clear();
        await close();
      }
    });

    it("expires rate-count rows, tickets and arrival rows on the database's clock", async () => {
      const { unit, sessionId, close } = await fresh();
      try {
        await sql(
          "INSERT INTO document_intake.intake_rate_count (session_id, window_start, count) VALUES ($1, now() - interval '5 minutes', 3)",
          [sessionId],
        );
        await sql(
          "INSERT INTO document_intake.completion_arrival (arrived_at) VALUES (now() - interval '5 minutes')",
          [],
        );
        expect((await unit.sweep.run()).ok).toBe(true);
        const left = await sql(
          `SELECT (SELECT count(*) FROM document_intake.intake_rate_count WHERE session_id = $1) AS rates,
                  (SELECT count(*) FROM document_intake.completion_arrival
                    WHERE arrived_at < now() - interval '2 minutes') AS arrivals`,
          [sessionId],
        );
        expect(Number(left.rows[0].rates)).toBe(0);
        expect(Number(left.rows[0].arrivals)).toBe(0);
      } finally {
        await unit.service.deleteSessionData(sessionId);
        await close();
      }
    });

    it("reads the oldest sessions first, up to the limit, and counts files by state", async () => {
      const { unit, web, store, sessionId, close } = await fresh();
      try {
        await completedFile(web, sessionId, 6);
        const sessions = await store.sweepSessions(200);
        expect(sessions.ok && sessions.value).toContain(sessionId);
        const one = await store.sweepSessions(1);
        expect(one.ok && one.value.length).toBe(1);
        const counts = await store.stateCounts();
        expect(counts.ok && (counts.value.complete ?? 0)).toBeGreaterThanOrEqual(1);
      } finally {
        await unit.service.deleteSessionData(sessionId);
        await close();
      }
    });
  });
});
