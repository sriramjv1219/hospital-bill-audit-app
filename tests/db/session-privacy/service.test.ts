// Step 31: the C7 operations against PostgreSQL (the app role's store), the two-tab concurrency
// test (NFR14.6) and `isLive` with the store stopped (BR10.1). Stub peers; synthetic sessions only;
// the credentials are made in the run.
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPrivacy, type SessionPrivacyUnit } from "@/units/session-privacy";
import { createSessionPool } from "@/units/session-privacy/store/pg/pool";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import type { SessionStore } from "@/units/session-privacy/store/store";
import { KNOWN, stubPeers, type StubPeers } from "../../unit/session-privacy/service/harness";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

const MIN = 60_000;

describeDb("the C7 operations on PostgreSQL", () => {
  let db: SpTestDatabase;
  let store: PgSessionStore;
  let offset = 0;
  const clock = { now: () => Date.now() + offset };

  beforeAll(async () => {
    db = await createSpTestDatabase({ owner: false });
    store = await db.store("session_privacy_app", 5);
  });
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(() => {
    offset = 0;
  });

  function unitWith(target: SessionStore, peers: StubPeers = stubPeers()): SessionPrivacyUnit {
    const config = readSessionPrivacyConfig(
      { CASE_PROCESSING_TIME_SCALE: process.env.CASE_PROCESSING_TIME_SCALE ?? "0.1" },
      "test",
      "app",
    );
    if (!config.ok) throw new Error(config.error.reason);
    return createSessionPrivacy({
      config: config.value,
      peers: peers.peers,
      isKnownText: (kind, versionId) => KNOWN[kind] === versionId,
      store: target,
      clock,
      after: { mode: "unavailable" },
    });
  }

  async function ready(unit: SessionPrivacyUnit): Promise<SessionId> {
    const started = await unit.service.startSession();
    if (!started.ok) throw new Error(started.error.code);
    const sessionId = started.value.sessionId;
    const consent = await unit.service.recordConsent({
      sessionId,
      noticeShown: true,
      processingConsent: true,
      noticeVersion: KNOWN.notice,
      consentWordingVersion: KNOWN.consentWording,
    });
    const declared = await unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
    });
    if (!consent.ok || !declared.ok) throw new Error("answers");
    return sessionId;
  }

  it("starts, answers, locks and resolves a session", async () => {
    const unit = unitWith(store);
    const sessionId = await ready(unit);
    expect((await unit.service.lockAnswers(sessionId)).ok).toBe(true);
    const resolved = await unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value).toMatchObject({
      sessionId,
      answersLocked: true,
      patientDeceased: false,
      gates: { processingConsent: true, declarationsComplete: true },
    });
    const locked = await unit.service.recordConsent({
      sessionId,
      noticeShown: true,
      processingConsent: false,
      noticeVersion: KNOWN.notice,
      consentWordingVersion: KNOWN.consentWording,
    });
    expect(locked.ok ? "ok" : locked.error.code).toBe("ANSWERS_LOCKED");
  });

  it("records the storage answer, the idle warning and the activity", async () => {
    const unit = unitWith(store);
    const sessionId = await ready(unit);
    expect((await unit.service.recordStorageConsent({ sessionId, keep: true })).ok).toBe(true);
    offset = 26 * MIN;
    const status = await unit.service.idleStatus(sessionId);
    expect(status.ok && status.value.warn).toBe(true);
    const warned = await store.readSession(sessionId);
    expect(warned.ok && warned.value?.session.idleWarningShownAt).toBeDefined();
    expect((await unit.service.touchActivity(sessionId)).ok).toBe(true);
    const touched = await store.readSession(sessionId);
    expect(touched.ok && touched.value?.session.idleWarningShownAt).toBeUndefined();
    expect(touched.ok && touched.value?.consent?.storageConsent).toBe("yes");
  });

  it("ends a 30-minute idle session on its next request (CN-SP14)", async () => {
    const unit = unitWith(store);
    const sessionId = await ready(unit);
    offset = 30 * MIN;
    const resolved = await unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok ? "ok" : resolved.error.code).toBe("SESSION_INVALID");
    const read = await store.readSession(sessionId);
    expect(read.ok && read.value?.session.state).toBe("ENDING");
    expect(await unit.liveness.isLive(sessionId)).toEqual({ ok: true, value: "ended" });
  });

  it("discards a session: every owner asked, the rows deleted, deleted true", async () => {
    const peers = stubPeers();
    const unit = unitWith(store, peers);
    const sessionId = await ready(unit);
    const answer = await unit.service.discardEverything(sessionId);
    expect(answer.ok && answer.value).toEqual({ deletionStarted: true, deletionConfirmed: true });
    expect(peers.cancel.calls).toBe(1);
    expect(peers.storeRecord.calls).toBe(0);
    for (const owner of Object.values(peers.owners)) expect(owner.calls).toBe(1);
    const read = await store.readSession(sessionId);
    expect(read.ok && read.value).toBeUndefined();
    const rows = await db
      .admin()
      .query(
        "SELECT count(*)::int AS n FROM session_privacy.session_rate_count WHERE session_id = $1",
        [sessionId],
      );
    expect(rows.rows[0].n).toBe(0);
  });

  it("finishes with storage consent yes: the record is stored before any owner deletes", async () => {
    const peers = stubPeers();
    const order: string[] = [];
    peers.storeRecord.behaviour = async () => (
      order.push("record"),
      { ok: true, value: { stored: true } }
    );
    peers.owners["findings-report"].behaviour = async () => (
      order.push("owner"),
      { ok: true, value: { deleted: true } }
    );
    const unit = unitWith(store, peers);
    const sessionId = await ready(unit);
    await unit.service.recordStorageConsent({ sessionId, keep: true });
    const answer = await unit.service.endSession({ sessionId, reason: "finished" });
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(order).toEqual(["record", "owner"]);
  });

  it("replaces a session with 'Start a new check'", async () => {
    const unit = unitWith(store);
    const old = await ready(unit);
    const started = await unit.service.startSession({ cookieValue: old, replaceExisting: true });
    expect(started.ok && started.value).toMatchObject({ isNew: true, previousDeleted: true });
    const read = await store.readSession(old);
    expect(read.ok && read.value).toBeUndefined();
  });

  it("50 sessions × 10 writes from two tabs: no lost write, at most 3 decisions each (NFR14.6)", async () => {
    let writes = 0;
    let conflicts = 0;
    const counting = new Proxy(store, {
      get(target, key, receiver) {
        const real = Reflect.get(target, key, receiver) as unknown;
        if (key !== "familyWrite" || typeof real !== "function") return real;
        return async (...args: unknown[]) => {
          writes += 1;
          const answer = await (
            real as (...a: unknown[]) => Promise<{ ok: boolean; value?: unknown }>
          ).apply(target, args);
          if (answer.ok && answer.value === "conflict") conflicts += 1;
          return answer;
        };
      },
    });
    const unit = unitWith(counting);
    const sessions: SessionId[] = [];
    for (let i = 0; i < 50; i += 1) {
      const started = await unit.service.startSession();
      if (!started.ok) throw new Error("start");
      sessions.push(started.value.sessionId);
    }
    // Each session's two tabs send their writes at the same moment, five times: a consent answer
    // from one tab and a keep-alive from the other, ten writes a session, 500 in all.
    const write = (sessionId: SessionId, tab: number, round: number) =>
      tab === 0
        ? unit.service.recordConsent({
            sessionId,
            noticeShown: true,
            processingConsent: round % 2 === 0,
            noticeVersion: KNOWN.notice,
            consentWordingVersion: KNOWN.consentWording,
          })
        : unit.service.touchActivity(sessionId);
    const results = await Promise.all(
      sessions.map(async (sessionId) => {
        const answers = [];
        for (let round = 0; round < 5; round += 1) {
          answers.push(
            ...(await Promise.all([write(sessionId, 0, round), write(sessionId, 1, round)])),
          );
        }
        return answers;
      }),
    );
    const failed = results.flat().filter((r) => !r.ok);
    expect(failed).toEqual([]);
    for (const sessionId of sessions) {
      const read = await store.readSession(sessionId);
      // Every write landed: ten family writes moved the revision ten times.
      expect(read.ok && read.value?.session.revision).toBe(10);
      expect(read.ok && read.value?.consent?.processingConsent).toBe("given");
    }
    // Each of the 500 operations landed with at most 3 decisions (none answered "kept changing"),
    // and at most one of each pair of writes sent at once needed a second try.
    expect(writes - conflicts).toBe(500);
    expect(conflicts).toBeLessThanOrEqual(250);
  }, 60_000);

  it("isLive answers unavailable with the store stopped, and a lookup never throws", async () => {
    // A stopped server: the same role's connection string, on a port nothing listens on.
    const url = new URL(await db.urlFor("session_privacy_app"));
    url.port = "1";
    const made = createSessionPool("session_privacy_app", {
      connectionString: url.toString(),
      max: 1,
      allowPlainConnection: true,
      connectWaitMs: 1_000,
    });
    if (!made.ok) throw new Error(made.error.reason);
    const stopped = new PgSessionStore({ pool: made.value });
    const unit = unitWith(stopped);
    const sessionId = newId("SessionId");
    try {
      expect(await unit.liveness.isLive(sessionId)).toEqual({ ok: true, value: "unavailable" });
      // The beta switch is off in this unit, so the lookup answers null without reading the store.
      expect(await unit.betaConsent.betaConsentFor(sessionId)).toEqual({ ok: true, value: null });
      const resolved = await unit.service.resolveSession({ cookieValue: sessionId });
      expect(resolved.ok ? "ok" : resolved.error.code).toBe("STORE_UNAVAILABLE");
    } finally {
      await made.value.pool.end();
    }
  });
});
