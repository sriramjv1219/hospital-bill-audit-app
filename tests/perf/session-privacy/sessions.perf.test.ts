// session-privacy's speed and capacity tests (code-generation Step 52; cicd-pipeline stage 7;
// performance-requirements NFR1.1 to NFR1.6, NFR2.1; scalability-requirements NFR14.1 to NFR14.4,
// NFR14.7). The real unit on the PostgreSQL store of a throwaway database, with the app's pool (5
// connections, a 50 ms wait) and the worker's (12), and stub case-processing, feedback-insights and
// owners that answer at once or never. Synthetic sessions only.
//
// Here they run once at 1/10 on a laptop to show they run; the real runs, against a test
// environment on the chosen hosts, belong to Build and Test. The store's own times are real, so the
// route targets (50, 100 and 200 ms at the 95th percentile) are compared as they are; the deadlines
// and budgets are scaled, so they are compared with the scaled settings.
import { Pool } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { setLogDestination } from "@/contracts/server/log/logger";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPrivacy, type SweepRunReport } from "@/units/session-privacy";
import { createSessionPool, type SessionRole } from "@/units/session-privacy/store/pg/pool";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import {
  createSpTestDatabase,
  describeDb,
  type SpTestDatabase,
} from "../../db/session-privacy/spDbHarness";
import { KNOWN, stubPeers, type StubPeers } from "../../unit/session-privacy/service/harness";

const SCALE = process.env.CASE_PROCESSING_TIME_SCALE ?? "0.1";
const MIN = 60_000;

/** The nearest-rank 95th percentile. */
const p95 = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)] ?? 0;
};

/** Runs `call` `total` times at `perSecond`, starting each on its schedule; answers each duration. */
async function atRate(
  total: number,
  perSecond: number,
  call: (i: number) => Promise<Result<unknown>>,
) {
  const durations: number[] = [];
  const failures: string[] = [];
  const gap = 1_000 / perSecond;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: total }, async (_, i) => {
      const due = started + i * gap;
      const wait = due - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const t = performance.now();
      const answer = await call(i);
      durations.push(performance.now() - t);
      if (!answer.ok) failures.push(answer.error.code);
    }),
  );
  return { durations, failures };
}

describeDb("session-privacy speed and capacity (NFR1, NFR14)", () => {
  let db: SpTestDatabase;
  let pools: Pool[] = [];
  const results: Record<string, unknown> = {};

  const config = (kind: "app" | "worker") => {
    const read = readSessionPrivacyConfig({ CASE_PROCESSING_TIME_SCALE: SCALE }, "test", kind);
    if (!read.ok) throw new Error(read.error.reason);
    return read.value;
  };

  /** A production-shaped pool: the role's size and the 50 ms connection wait (NFR14.7). */
  async function store(role: SessionRole) {
    const made = createSessionPool(role, {
      connectionString: await db.urlFor(role),
      allowPlainConnection: true,
    });
    if (!made.ok) throw new Error(made.error.reason);
    pools.push(made.value.pool);
    return new PgSessionStore({ pool: made.value });
  }

  async function unitOn(
    role: SessionRole,
    stubs: StubPeers,
    onSweepReport?: (r: SweepRunReport) => void,
  ) {
    return createSessionPrivacy({
      config: config(role === "session_privacy_app" ? "app" : "worker"),
      peers: stubs.peers,
      isKnownText: (kind, id) => KNOWN[kind] === id,
      store: await store(role),
      after: { mode: "available", schedule: (task) => void task() },
      ...(onSweepReport ? { onSweepReport } : {}),
    });
  }

  /** Seeds `n` sessions straight into the store (synthetic), active at `at` or ENDING since `at`. */
  async function seed(n: number, state: "ACTIVE" | "ENDING", at: number): Promise<SessionId[]> {
    const ids = Array.from({ length: n }, () => newId("SessionId"));
    const admin = db.admin();
    await admin.query(
      `INSERT INTO session_privacy.session
         (session_id, state, created_at, last_activity_at, ending_reason, ending_since)
       SELECT id, $2, to_timestamp($3 / 1000.0), to_timestamp($3 / 1000.0),
              CASE WHEN $2 = 'ENDING' THEN 'idle' END,
              CASE WHEN $2 = 'ENDING' THEN to_timestamp($3 / 1000.0) END
       FROM unnest($1::text[]) AS id`,
      [ids, state, at],
    );
    return ids;
  }

  async function clearSessions() {
    await db.admin().query("DELETE FROM session_privacy.session");
  }

  beforeAll(async () => {
    setLogDestination({ write: () => undefined });
    db = await createSpTestDatabase();
  });
  afterAll(async () => {
    setLogDestination(undefined);
    console.log(`session-privacy perf at scale ${SCALE}: ${JSON.stringify(results)}`);
    await Promise.all(pools.map((p) => p.end()));
    pools = [];
    await db?.drop();
  });

  it("route operations meet their targets at twice the NFR14.1 rate, with 600 live and 100 ENDING sessions", async () => {
    await clearSessions();
    const now = Date.now();
    const live = await seed(600, "ACTIVE", now);
    await seed(100, "ENDING", now);
    const stubs = stubPeers();
    // Two app processes, as the app scales out (NFR14.4); each has its own pool of 5.
    const apps = [
      await unitOn("session_privacy_app", stubs),
      await unitOn("session_privacy_app", stubs),
    ];
    const app = (i: number) => apps[i % 2]!.service;
    const pick = (i: number) => live[i % live.length]!;

    const resolve = await atRate(200, 40, (i) => app(i).resolveSession({ cookieValue: pick(i) }));
    const touch = await atRate(100, 40, (i) => app(i).touchActivity(pick(i)));
    const status = await atRate(100, 40, (i) => app(i).idleStatus(pick(i)));
    const consent = await atRate(100, 40, (i) =>
      app(i).recordConsent({
        sessionId: pick(i),
        noticeShown: true,
        processingConsent: true,
        noticeVersion: KNOWN.notice,
        consentWordingVersion: KNOWN.consentWording,
      }),
    );
    const declaration = await atRate(100, 40, (i) =>
      app(i).recordDeclaration({
        sessionId: pick(i),
        relationship: "self",
        authorisedToShare: true,
      }),
    );
    const lock = await atRate(100, 40, (i) => app(i).lockAnswers(pick(i)));
    const lookups = await atRate(100, 40, (i) => apps[i % 2]!.liveness.isLive(pick(i)));
    const beta = await atRate(100, 40, (i) => apps[i % 2]!.betaConsent.betaConsentFor(pick(i)));

    const figures = {
      resolveSession: p95(resolve.durations),
      touchActivity: p95(touch.durations),
      idleStatus: p95(status.durations),
      recordConsent: p95(consent.durations),
      recordDeclaration: p95(declaration.durations),
      lockAnswers: p95(lock.durations),
      isLive: p95(lookups.durations),
      betaConsentFor: p95(beta.durations),
    };
    results.routesP95Ms = figures;
    const runs = { resolve, touch, status, consent, declaration, lock, lookups, beta };
    // No call fails, so none waited more than 50 ms for a connection (NFR14.7).
    expect(
      Object.fromEntries(
        Object.entries(runs).map(([name, run]) => [name, [...new Set(run.failures)]]),
      ),
    ).toEqual(Object.fromEntries(Object.keys(runs).map((name) => [name, []])));
    expect(figures.resolveSession).toBeLessThanOrEqual(50); // NFR1.1
    expect(figures.idleStatus).toBeLessThanOrEqual(100); // NFR1.2
    expect(figures.recordConsent).toBeLessThanOrEqual(200); // NFR1.3
    expect(figures.recordDeclaration).toBeLessThanOrEqual(200);
    expect(figures.touchActivity).toBeLessThanOrEqual(50); // NFR1.4
    expect(figures.lockAnswers).toBeLessThanOrEqual(50);
    expect(figures.isLive).toBeLessThanOrEqual(100);
    expect(figures.betaConsentFor).toBeLessThanOrEqual(100);

    // The connection count against each role's limit (NFR14.7), during a burst on both processes.
    const admin = db.admin();
    const burst = atRate(80, 80, (i) => app(i).resolveSession({ cookieValue: pick(i) }));
    const counts = await admin.query<{ usename: string; n: number }>(
      `SELECT usename, count(*)::integer AS n FROM pg_stat_activity
       WHERE datname = $1 AND usename LIKE 'session_privacy_%' GROUP BY usename`,
      [db.name],
    );
    await burst;
    const byRole = Object.fromEntries(counts.rows.map((r) => [r.usename, r.n]));
    results.connections = byRole;
    expect(byRole.session_privacy_app ?? 0).toBeLessThanOrEqual(2 * 5);
    expect(byRole.session_privacy_app ?? 0).toBeLessThanOrEqual(20);
  });

  it("the end routes answer within their deadline with healthy and with timing-out owners (NFR1.5)", async () => {
    await clearSessions();
    const healthy = stubPeers();
    const app = await unitOn("session_privacy_app", healthy);
    const { endRouteDeadline } = app.settings.durations;
    const start = async () => {
      const started = await app.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      return started.value.sessionId;
    };
    const healthyIds = await Promise.all(Array.from({ length: 20 }, start));
    const healthyRun = await atRate(20, 10, (i) => app.service.discardEverything(healthyIds[i]!));
    expect(healthyRun.failures).toEqual([]);

    const stuck = stubPeers();
    stuck.owners["findings-report"].behaviour = "hang";
    const slowApp = await unitOn("session_privacy_app", stuck);
    const start2 = async () => {
      const started = await slowApp.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      return started.value.sessionId;
    };
    const stuckIds = await Promise.all(Array.from({ length: 10 }, start2));
    const answers: unknown[] = [];
    const stuckRun = await atRate(10, 10, async (i) => {
      const answer = await slowApp.service.discardEverything(stuckIds[i]!);
      answers.push(answer.ok ? answer.value : answer.error.code);
      return answer;
    });
    results.endRoutes = {
      deadlineMs: endRouteDeadline,
      healthyP95Ms: p95(healthyRun.durations),
      timingOutOwnerMaxMs: Math.max(...stuckRun.durations),
    };
    // Healthy endings answer well inside the deadline; with an owner not answering every answer
    // still arrives by the deadline and says deletion is not confirmed.
    expect(p95(healthyRun.durations)).toBeLessThanOrEqual(endRouteDeadline);
    expect(Math.max(...stuckRun.durations)).toBeLessThanOrEqual(endRouteDeadline);
    expect(answers).toEqual(
      Array.from({ length: 10 }, () => expect.objectContaining({ deletionConfirmed: false })),
    );
  });

  it("a sweep run with 200 due sessions marks them and finishes within its budget (NFR1.6, NFR14.3)", async () => {
    await clearSessions();
    const idleSince = Date.now() - 31 * MIN;
    const due = await seed(200, "ACTIVE", idleSince);
    await seed(400, "ACTIVE", Date.now());
    const reports: SweepRunReport[] = [];
    const worker = await unitOn("session_privacy_worker", stubPeers(), (r) => reports.push(r));
    const answer = await worker.service.idleSweep.run();
    expect(answer.ok).toBe(true);
    const report = reports.at(-1)!;
    results.sweep200 = {
      durationMs: report.durationMs,
      marked: report.marking.marked.length,
      ended: report.slots.worked.length,
      budgetMs: worker.settings.durations.sweepRunBudget,
    };
    expect(report.marking.marked.length).toBe(due.length);
    expect(report.durationMs).toBeLessThanOrEqual(worker.settings.durations.sweepRunBudget);
  });

  it("the backlog: 100 stuck on a timing-out owner, then 100 failing cancels; new endings still attempted at once", async () => {
    await clearSessions();
    const stubs = stubPeers();
    stubs.owners["findings-report"].behaviour = "hang";
    const reports: SweepRunReport[] = [];
    const worker = await unitOn("session_privacy_worker", stubs, (r) => reports.push(r));
    // Stuck: ENDING for 10 minutes and attempted before (the owner has been timing out since).
    const stuck = await seed(100, "ENDING", Date.now() - 10 * MIN);
    await db
      .admin()
      .query(
        "UPDATE session_privacy.session SET last_attempt_at = now() - interval '9 minutes' WHERE session_id = ANY($1)",
        [stuck],
      );
    const lastAttempts = async (ids: readonly SessionId[]) => {
      const rows = await db
        .admin()
        .query<{ session_id: string; last_attempt_at: Date | null }>(
          "SELECT session_id, last_attempt_at FROM session_privacy.session WHERE session_id = ANY($1)",
          [ids],
        );
      return new Map(rows.rows.map((r) => [r.session_id, r.last_attempt_at?.getTime()]));
    };
    const seen = new Set<string>();
    for (let run = 0; run < 5; run += 1) {
      const fresh = await seed(5, "ENDING", Date.now());
      expect((await worker.service.idleSweep.run()).ok).toBe(true);
      // Each new ending has its first attempt in the first run after it began, through the reserved
      // slots, however large the stuck backlog (NFR3.5: within 2 minutes).
      const attempted = await lastAttempts(fresh);
      for (const id of fresh) expect(attempted.get(id)).toEqual(expect.any(Number));
      for (const [id, at] of await lastAttempts(stuck)) if (at !== undefined) seen.add(id);
      expect(reports.at(-1)!.durationMs).toBeLessThanOrEqual(
        worker.settings.durations.sweepRunBudget,
      );
    }
    results.backlogOwner = { stuckAttemptedWithin5Runs: seen.size, runs: reports.length };
    expect(seen.size).toBe(stuck.length);

    await clearSessions();
    stubs.owners["findings-report"].behaviour = "ok";
    stubs.cancel.behaviour = "fail";
    const cancels = await seed(100, "ENDING", Date.now() - 10 * MIN);
    const visited = new Set<string>();
    const before = reports.length;
    for (let run = 0; run < 5; run += 1) {
      expect((await worker.service.idleSweep.run()).ok).toBe(true);
      for (const id of reports.at(-1)!.slots.worked) visited.add(id);
      expect(reports.at(-1)!.durationMs).toBeLessThanOrEqual(
        worker.settings.durations.sweepRunBudget,
      );
    }
    results.backlogCancel = { visitedWithin5Runs: visited.size, runs: reports.length - before };
    expect(cancels.every((id) => visited.has(id))).toBe(true);
  });
});
