// Step 54: the restore drill on the throwaway PostgreSQL (NFR3.3; infrastructure-specification
// "Restore runbook"; cicd-pipeline stage 8). Synthetic sessions are live and ENDING, and
// feedback-insights holds a row and a closed marker of them; the drill drops the schemas, runs the
// bootstrap, the migrations and the configuration check (ci), and checks the probe, the old cookies
// and feedback-insights' rows. There is no hosted app yet, so the requests the post-deploy check
// would send over HTTP are answered by a small stand-in of the three routes the drill uses, built on
// the real unit and the real cookie header over the restored store. Synthetic data only; nothing is
// deployed.
import type { SessionId } from "@/contracts/types/ids";
import { sessionCookieHeader } from "@/contracts/server/routes/cookie";
import { PROBE_TOKEN_HEADER } from "@/contracts/server/routes/probe";
import { newId } from "@/contracts/server/ids/newId";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPrivacy, type SessionPrivacyUnit } from "@/units/session-privacy";
import {
  DRILL_GUARD_ENV,
  DRILL_GUARD_VALUE,
  RESTORE_TARGET_MS,
  restoreDrill,
} from "@/scripts/session-privacy/restore-drill";
import type { DeployRequest, SendRequest } from "@/scripts/session-privacy/post-deploy-check";
import { KNOWN, stubPeers } from "../../unit/session-privacy/service/harness";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

jest.setTimeout(120_000);

const GUARD = { [DRILL_GUARD_ENV]: DRILL_GUARD_VALUE };
const NO_STORE = { "Cache-Control": "no-store" };

/** The three routes the drill sends to, answered by the unit as the app's handlers would. */
function routeStandIn(unit: SessionPrivacyUnit, probeToken: string): SendRequest {
  const service = unit.service;
  return async (request: DeployRequest) => {
    if (request.method === "POST" && request.path === "/probe/session") {
      if (request.headers?.[PROBE_TOKEN_HEADER] !== probeToken)
        return new Response(null, { status: 404 });
      const started = await service.startSession({ probe: true });
      if (!started.ok) return new Response(null, { status: 503, headers: NO_STORE });
      return new Response(null, {
        status: 201,
        headers: { ...NO_STORE, "Set-Cookie": sessionCookieHeader(started.value.sessionId) },
      });
    }
    const resolved = await service.resolveSession({
      cookieValue: request.cookie ?? "",
      ...(request.method === "DELETE" ? { purpose: "discard" as const } : {}),
    });
    if (!resolved.ok) {
      const status = resolved.error.code === "SESSION_INVALID" ? 401 : 503;
      return new Response(null, { status, headers: NO_STORE });
    }
    if (request.method === "DELETE" && request.path === "/session") {
      const ended = await service.discardEverything(resolved.value.sessionId);
      if (!ended.ok) return new Response(null, { status: 503, headers: NO_STORE });
      return Response.json(
        { deleted: ended.value.deletionConfirmed },
        { status: 202, headers: NO_STORE },
      );
    }
    if (request.method === "GET" && request.path === "/session/status") {
      return Response.json({}, { status: 200, headers: NO_STORE });
    }
    return new Response(null, { status: 404 });
  };
}

describeDb("the restore drill on the throwaway server (Step 54; NFR3.3)", () => {
  let db: SpTestDatabase;
  beforeEach(async () => {
    db = await createSpTestDatabase();
  });
  afterEach(async () => {
    await db?.drop();
  });

  async function unitOn(): Promise<SessionPrivacyUnit> {
    const config = readSessionPrivacyConfig({ CASE_PROCESSING_TIME_SCALE: "0.1" }, "test", "app");
    if (!config.ok) throw new Error(config.error.reason);
    return createSessionPrivacy({
      config: config.value,
      peers: stubPeers().peers,
      isKnownText: (kind, versionId) => KNOWN[kind] === versionId,
      store: await db.store("session_privacy_app"),
      clock: { now: () => Date.now() },
      after: { mode: "unavailable" },
    });
  }

  const gateEnv = async () => ({
    SESSION_PRIVACY_CHECK_DATABASE_URL: await db.urlFor("session_privacy_check"),
    SESSION_PRIVACY_MIGRATION_DATABASE_URL: await db.urlFor("session_privacy_migrate"),
    SESSION_FEEDBACK_INSIGHTS_MIGRATION_DATABASE_URL: await db.urlFor(
      "session_feedback_insights_migrate",
    ),
  });

  it("drops the store with sessions live and ENDING, restores it well within 2 hours and passes every check", async () => {
    const unit = await unitOn();
    const live: SessionId[] = [];
    for (let i = 0; i < 3; i += 1) {
      const started = await unit.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      live.push(started.value.sessionId);
    }
    const ending: SessionId[] = [];
    for (let i = 0; i < 2; i += 1) {
      const started = await unit.service.startSession();
      if (!started.ok) throw new Error(started.error.code);
      const marked = await unit.store.markEnding(started.value.sessionId, {
        reason: "idle",
        now: Date.now(),
      });
      expect(marked.ok).toBe(true);
      ending.push(started.value.sessionId);
    }
    const admin = db.admin();
    await admin.query(
      `INSERT INTO session_feedback_insights.guarded_row (entity, session_id, key, value)
       VALUES ('session', $1, 'answer', '"talk-to-billing-desk"')`,
      [live[0]],
    );
    await admin.query(
      `INSERT INTO session_feedback_insights.closed_session (session_id, closed_at, expires_at)
       VALUES ($1, now(), now() + interval '1 day')`,
      [ending[0]],
    );

    const probeToken = newId("JobId");
    const report = await restoreDrill(
      {
        adminUrl: db.url,
        env: await gateEnv(),
        profile: "ci",
        send: routeStandIn(unit, probeToken),
        probeToken,
      },
      GUARD,
    );

    expect(report.lines.join("\n")).toContain("restore drill passed");
    expect(report.passed).toBe(true);
    expect(report.lost).toEqual({ active: 3, ending: 2 });
    expect(report.withinTarget).toBe(true);
    expect(report.restoreMs).toBeLessThan(RESTORE_TARGET_MS);
    expect(report.checks.map((c) => [c.name, c.passed])).toEqual([
      ["deploy gate", true],
      ["restore time", true],
      ["probe session", true],
      ["old cookies", true],
      ["feedback-insights rows", true],
    ]);
    // The store is empty and working: the probe's session was ended, nothing else is there.
    const { rows } = await admin.query("SELECT count(*)::int AS n FROM session_privacy.session");
    expect(rows[0].n).toBe(0);
    const printed = report.lines.join("\n");
    for (const id of [...live, ...ending]) expect(printed).not.toContain(id);
    expect(printed).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("fails the drill when a lost session's old cookie still answers", async () => {
    const unit = await unitOn();
    const started = await unit.service.startSession();
    if (!started.ok) throw new Error(started.error.code);
    const probeToken = newId("JobId");
    const real = routeStandIn(unit, probeToken);
    // A store that was not really dropped keeps answering the old cookie.
    const stale: SendRequest = (request) =>
      request.path === "/session/status"
        ? Promise.resolve(new Response(null, { status: 200 }))
        : real(request);
    const report = await restoreDrill(
      { adminUrl: db.url, env: await gateEnv(), profile: "ci", send: stale, probeToken },
      GUARD,
    );
    expect(report.passed).toBe(false);
    expect(report.checks.find((c) => c.name === "old cookies")).toMatchObject({
      passed: false,
      detail: "1 of 1 old cookie(s) did not answer 401",
    });
    expect(report.lines.join("\n")).not.toContain(started.value.sessionId);
  });

  it("refuses without the test-environment guard and drops nothing", async () => {
    const unit = await unitOn();
    const started = await unit.service.startSession();
    if (!started.ok) throw new Error(started.error.code);
    const report = await restoreDrill(
      {
        adminUrl: db.url,
        env: await gateEnv(),
        profile: "ci",
        send: routeStandIn(unit, "t"),
        probeToken: "t",
      },
      {},
    );
    expect(report.passed).toBe(false);
    expect(report.lines[0]).toMatch(/^restore drill refused: set SESSION_PRIVACY_RESTORE_DRILL=/);
    const { rows } = await db
      .admin()
      .query("SELECT count(*)::int AS n FROM session_privacy.session");
    expect(rows[0].n).toBe(1);
  });
});
