// Step 51: the post-deploy checks (Step 50; cicd-pipeline section 6; monitoring-design "Post-deploy
// checks that touch monitoring"; Infrastructure Design R-09). The route checks call the real
// app/api route modules in process through the wired unit, with a probe token made in the test; the
// output is captured and searched for the probe's cookie value. No real environment is touched.
import * as betaConsentRoute from "@/app/api/beta-consent/route";
import * as consentRoute from "@/app/api/consent/route";
import * as declarationRoute from "@/app/api/declaration/route";
import * as probeRoute from "@/app/api/probe/session/route";
import * as finishRoute from "@/app/api/session/finish/route";
import * as keepAliveRoute from "@/app/api/session/keep-alive/route";
import * as sessionRoute from "@/app/api/session/route";
import * as statusRoute from "@/app/api/session/status/route";
import * as storageConsentRoute from "@/app/api/storage-consent/route";
import { newId } from "@/contracts/server/ids/newId";
import type { BoundaryHandler } from "@/contracts/server/routes/boundary";
import { getContainer } from "@/contracts/standins/container";
import type { StreamItem } from "@/scripts/lib/check-alerts";
import {
  checkConfiguration,
  checkForeignOrigin,
  checkNoCookieRoutes,
  checkProbe,
  checkStuckEndings,
  checkSweepAndGauges,
  cookieAttributesProblems,
  formatReport,
  runPostDeployChecks,
  type SendRequest,
} from "@/scripts/session-privacy/post-deploy-check";
import { apiEnv, call, FOREIGN, type ApiEnv } from "../../contracts/api/helpers";
import { captureLogs } from "../../contracts/harness/logCapture";

const HANDLERS: Record<string, BoundaryHandler> = {
  "POST /session": sessionRoute.POST,
  "DELETE /session": sessionRoute.DELETE,
  "GET /session/status": statusRoute.GET,
  "POST /session/keep-alive": keepAliveRoute.POST,
  "POST /session/finish": finishRoute.POST,
  "POST /consent": consentRoute.POST,
  "POST /declaration": declarationRoute.POST,
  "POST /beta-consent": betaConsentRoute.POST,
  "POST /storage-consent": storageConsentRoute.POST,
  "POST /probe/session": probeRoute.POST,
};

/** The deployment's routes, in process. */
const inProcess: SendRequest = (request) => {
  const handler = HANDLERS[`${request.method} ${request.path}`];
  if (!handler) throw new Error(`no route ${request.method} ${request.path}`);
  return call(handler, request.method, request.path, {
    origin: request.origin === "own" ? undefined : request.origin === "foreign" ? FOREIGN : null,
    ...(request.cookie ? { cookie: request.cookie } : {}),
    ...(request.json !== undefined ? { json: request.json } : {}),
    ...(request.headers ? { headers: { ...request.headers } } : {}),
  });
};

/** A probe token made in the test from two contracts IDs' random parts. */
const newToken = () => `${newId("JobId").slice(4)}${newId("JobId").slice(4)}`;

const T = Date.parse("2026-12-28T10:00:00.000Z");
const SEC = 1_000;

/** A healthy worker's lines from `from`: a run with its four gauges each minute. */
function sweepLines(from: number, minutes = 3): StreamItem[] {
  return Array.from({ length: minutes }, (_, m) => [
    { at: from + m * 60 * SEC + 5 * SEC, name: "session.sweep" },
    ...[
      "session-privacy.active",
      "session-privacy.ending",
      "session-privacy.ending-over-1h",
      "session-privacy.expired-rows",
    ].map((name) => ({ at: from + m * 60 * SEC + 5 * SEC, name, fields: { count: 0 } })),
  ]).flat();
}

const LAUNCH = {
  APP_BUILD_PROFILE: "launch",
  NEXT_TELEMETRY_DISABLED: "1",
  SESSION_PRIVACY_AFTER_RESPONSE: "unavailable",
};

describe("the route checks, against the real routes in process", () => {
  let env: ApiEnv;
  let token: string;
  beforeEach(async () => {
    token = newToken();
    process.env.DOCUMENT_INTAKE_PROBE_TOKEN = token;
    env = await apiEnv();
  });
  afterEach(async () => {
    delete process.env.DOCUMENT_INTAKE_PROBE_TOKEN;
    await env.cleanup();
  });

  it("passes the foreign-Origin, no-cookie and no-store checks", async () => {
    expect(await checkForeignOrigin(inProcess)).toMatchObject({ passed: true });
    const checks = await checkNoCookieRoutes(inProcess);
    expect(checks.map((c) => [c.name, c.passed])).toEqual([
      ["no cookie", true],
      ["no-store", true],
    ]);
  });

  it("asserts the probe cookie's attributes, ends it with deleted true, and never prints its value", async () => {
    const logs = captureLogs();
    try {
      let cookieValue = "";
      const watching: SendRequest = async (request) => {
        const response = await inProcess(request);
        const set = response.headers.get("set-cookie");
        if (request.path === "/probe/session" && set)
          cookieValue = /hbc_session=([^;]*)/.exec(set)![1]!;
        return response;
      };
      const { result, endedAt } = await checkProbe(watching, token, () => T);
      expect(result).toMatchObject({ name: "probe session", passed: true });
      expect(endedAt).toBe(T);
      expect(cookieValue.length).toBeGreaterThan(10);
      expect(JSON.stringify(result)).not.toContain(cookieValue);
      expect(logs.raw()).not.toContain(cookieValue);
      const read = await getContainer().sessionPrivacyUnit.store.readSession(cookieValue as never);
      expect(read.ok && read.value).toBeUndefined();
    } finally {
      logs.stop();
    }
  });

  it("fails the probe with a wrong token, without printing the token", async () => {
    const { result } = await checkProbe(inProcess, newToken(), () => T);
    expect(result).toMatchObject({ passed: false });
    expect(result.detail).toContain("404");
    expect(result.detail).not.toContain(token);
  });

  it("runs every check, counting the probe's call in the next calls line", async () => {
    const report = await runPostDeployChecks({
      send: inProcess,
      probeToken: token,
      workerStartedAt: T - 30 * SEC,
      now: () => T,
      events: async () => {
        const taken = await getContainer().sessionPrivacyUnit.store.takeCalls(
          Number.MAX_SAFE_INTEGER,
        );
        const calls = taken.ok ? taken.value.reduce((n, m) => n + m.calls, 0) : 0;
        return [
          ...sweepLines(T - 30 * SEC),
          { at: T + 70 * SEC, name: "session-privacy.calls", fields: { count: calls, failed: 0 } },
        ];
      },
      env: LAUNCH,
      hostingDecision: "unavailable",
      stuckCountOnly: async () => "0\n",
    });
    expect(report.checks.filter((c) => !c.passed)).toEqual([]);
    expect(report.passed).toBe(true);
    expect(formatReport(report)).toContain("session-privacy post-deploy checks: passed");
  });
});

describe("each check fails as stated", () => {
  const answer = (status: number, headers: Record<string, string> = {}, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
  const noStore = { "cache-control": "no-store" };

  it("fails a foreign Origin that is served, and an answer without no-store", async () => {
    expect((await checkForeignOrigin(async () => answer(201, noStore))).passed).toBe(false);
    expect((await checkForeignOrigin(async () => answer(403))).detail).toContain("no-store");
  });

  it("fails a status route that answers without a cookie, and a cached session route", async () => {
    const send: SendRequest = async (r) =>
      r.path === "/session/status"
        ? answer(200, noStore)
        : answer(401, r.path === "/consent" ? {} : noStore);
    const [noCookie, store] = await checkNoCookieRoutes(send);
    expect(noCookie).toMatchObject({ passed: false });
    expect(store!.detail).toContain("without no-store: POST /consent");
  });

  it("names each wrong cookie attribute, and fails a probe whose deletion is not confirmed", async () => {
    expect(
      cookieAttributesProblems("hbc_session=x; Path=/; HttpOnly; Secure; SameSite=Lax"),
    ).toEqual([]);
    expect(
      cookieAttributesProblems(
        "hbc_session=x; Path=/app; SameSite=Strict; Domain=example.org; Max-Age=60",
      ),
    ).toEqual([
      "HttpOnly missing",
      "Secure missing",
      "SameSite=Lax missing",
      "Path=/ missing",
      "a Domain is set",
      "a lifetime is set",
    ]);
    const cookie = {
      ...noStore,
      "set-cookie": "hbc_session=made-up-value; Path=/; HttpOnly; Secure; SameSite=Lax",
    };
    const pending: SendRequest = async (r) =>
      r.path === "/probe/session" ? answer(201, cookie) : answer(202, noStore, { deleted: false });
    const { result } = await checkProbe(pending, "t", () => T);
    expect(result).toMatchObject({
      passed: false,
      detail: "DELETE /session did not answer deleted true",
    });
    expect(JSON.stringify(result)).not.toContain("made-up-value");
    const badCookie: SendRequest = async () =>
      answer(201, { ...noStore, "set-cookie": "hbc_session=v; Path=/" });
    expect((await checkProbe(badCookie, "t", () => T)).result.detail).toContain("HttpOnly missing");
  });

  it("fails a sweep later than 2 minutes, a missing gauge, and an uncounted probe call", () => {
    expect(checkSweepAndGauges(sweepLines(T), T).passed).toBe(true);
    expect(checkSweepAndGauges(sweepLines(T + 3 * 60 * SEC), T).detail).toContain(
      "no session.sweep",
    );
    const noExpired = sweepLines(T).filter((e) => e.name !== "session-privacy.expired-rows");
    expect(checkSweepAndGauges(noExpired, T).detail).toContain("session-privacy.expired-rows");
    expect(checkSweepAndGauges(sweepLines(T), T, T + 10 * SEC).detail).toContain("not counted");
    const late = [
      ...sweepLines(T),
      { at: T + 10 * SEC + 4 * 60 * SEC, name: "session-privacy.calls", fields: { count: 1 } },
    ];
    expect(checkSweepAndGauges(late, T, T + 10 * SEC).passed).toBe(false);
  });

  it("fails the configuration off the release and an R-02 value other than the hosting decision", () => {
    expect(checkConfiguration(LAUNCH, "unavailable").passed).toBe(true);
    expect(
      checkConfiguration(
        { APP_BUILD_PROFILE: "skeleton", CASE_PROCESSING_TIME_SCALE: "0.1" },
        "unavailable",
      ).detail,
    ).toBe(
      "APP_BUILD_PROFILE is not launch; CASE_PROCESSING_TIME_SCALE is not 1; NEXT_TELEMETRY_DISABLED is not 1; SESSION_PRIVACY_AFTER_RESPONSE is available, the hosting decision says unavailable",
    );
    expect(
      checkConfiguration({ ...LAUNCH, SESSION_PRIVACY_AFTER_RESPONSE: "maybe" }, "available")
        .passed,
    ).toBe(false);
  });

  it("fails stuck endings above 0, a failed count and anything that is not a number", async () => {
    expect((await checkStuckEndings(async () => "0")).passed).toBe(true);
    expect((await checkStuckEndings(async () => "2\n")).detail).toBe(
      "2 ENDING for an hour or more",
    );
    expect((await checkStuckEndings(async () => "ses_x\t2026")).passed).toBe(false);
    expect(
      (
        await checkStuckEndings(async () => {
          throw new Error("exit 1");
        })
      ).detail,
    ).toBe("stuck-endings --count-only failed");
  });

  it("reports a check that throws as failed and never throws itself", async () => {
    const report = await runPostDeployChecks({
      send: async () => {
        throw new Error("connection refused");
      },
      probeToken: "t",
      workerStartedAt: T,
      events: async () => {
        throw new Error("logging service down");
      },
      env: LAUNCH,
      hostingDecision: "unavailable",
      stuckCountOnly: async () => "0",
    });
    expect(report.passed).toBe(false);
    expect(report.checks.map((c) => [c.name, c.passed])).toEqual([
      ["foreign Origin", false],
      ["no cookie", false],
      ["probe session", false],
      ["sweep and gauges", false],
      ["configuration", true],
      ["stuck endings", true],
    ]);
  });
});
