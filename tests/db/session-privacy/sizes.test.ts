// Step 14: the store-size check (NFR14.5): a session's rows are a few kilobytes, and after every
// session has ended no session row remains. Synthetic sessions only.
import { newId } from "@/contracts/server/ids/newId";
import type { SessionId } from "@/contracts/types/ids";
import { T0 } from "../../unit/session-privacy/store/storeContract";
import { minuteStartOf } from "@/units/session-privacy/store/store";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

const SESSIONS = 200;

describeDb("the session store's size (NFR14.5)", () => {
  let db: SpTestDatabase;
  beforeAll(async () => {
    db = await createSpTestDatabase({ owner: false });
  });
  afterAll(async () => {
    await db?.drop();
  });

  it("keeps each full session to a few kilobytes and leaves nothing once they have ended", async () => {
    const store = await db.store("session_privacy_worker", 4);
    const ids: SessionId[] = [];
    for (let i = 0; i < SESSIONS; i += 1) {
      const sessionId = newId("SessionId");
      ids.push(sessionId);
      await store.createSession({ sessionId, now: T0, isProbe: false });
      await store.familyWrite(sessionId, 0, {
        consent: {
          noticeVersion: "notice-2026-12-27",
          consentWordingVersion: "consent-2026-12-27",
          processingConsent: "given",
          noticeShownAt: T0,
          processingDecidedAt: T0,
          storageConsent: "yes",
          storageDecidedAt: T0,
        },
        declaration: {
          relationship: "spouse",
          authorisedToShare: true,
          patientIsMinor: false,
          adultDeclaration: "patient-agrees",
          complete: true,
          declaredAt: T0,
        },
      });
      for (let m = 0; m < 5; m += 1)
        await store.countRate(sessionId, minuteStartOf(T0) + m * 60_000);
    }
    const admin = db.admin();
    await admin.query("ANALYZE session_privacy.session");
    const size = await admin.query<{ bytes: string }>(
      `SELECT sum(pg_total_relation_size(c.oid))::bigint AS bytes FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'session_privacy' AND c.relkind = 'r'`,
    );
    const perSession = Number(size.rows[0]?.bytes) / SESSIONS;
    // A few kilobytes per session, indexes and page overhead included.
    expect(perSession).toBeLessThan(8 * 1024);
    for (const sessionId of ids) {
      const marked = await store.markEnding(sessionId, {
        reason: "finished",
        now: T0,
        claimUntil: T0 + 120_000,
      });
      if (!marked.ok || marked.value.kind !== "marked" || !marked.value.claim)
        throw new Error("mark");
      expect(await store.deleteOwnEntries(marked.value.claim)).toEqual({
        ok: true,
        value: "deleted",
      });
    }
    const left = await admin.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM session_privacy.session)
            + (SELECT count(*) FROM session_privacy.consent_record)
            + (SELECT count(*) FROM session_privacy.patient_declaration)
            + (SELECT count(*) FROM session_privacy.session_rate_count)
            + (SELECT count(*) FROM session_privacy.owner_attempt) AS n`,
    );
    expect(Number(left.rows[0]?.n)).toBe(0);
  });
});
