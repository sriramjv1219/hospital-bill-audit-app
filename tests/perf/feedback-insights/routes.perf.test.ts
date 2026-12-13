// The feedback route load test (feedback-insights plan Step 21, Q6 A; NFR1.1, NFR14.1; Infra R-02,
// R-05). 50 made-up sessions, each at its limit of 60 calls a minute, so 3,000 calls a minute across
// the four route handlers in process, against the in-memory session store with a configured delay
// per call. `FEEDBACK_INSIGHTS_PERF=short|full` runs 1 or 10 minutes. The p95 and p99 are compared
// with 300 ms and 1 s and recorded with the 429 count in `perf-results/feedback-insights-routes.json`;
// the comparison never fails the run, which only checks that every call answered a known status.
// The run against a hosted test environment belongs to Build and Test. Synthetic data only.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as insuranceRoute from "@/app/api/insurance-interest/route";
import * as planRoute from "@/app/api/plan/route";
import * as ratingRoute from "@/app/api/findings/[findingId]/rating/route";
import type { FindingId, SessionId } from "@/contracts/types/ids";
import { readRuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { processSingleton } from "@/contracts/server/config/processSingleton";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { setLogDestination } from "@/contracts/server/log/logger";
import { createContainer, getContainer } from "@/contracts/standins/container";
import { percentile } from "@/units/feedback-insights/telemetry/alertEvaluator";
import { apiEnv, call, type ApiEnv } from "@/tests/unit/contracts/api/helpers";
import { openSession } from "@/tests/unit/contracts/api/journey";
import { finding } from "@/tests/unit/feedback-insights/logicHarness";

const FORM = process.env.FEEDBACK_INSIGHTS_PERF === "full" ? "full" : "short";
const MINUTES = FORM === "full" ? 10 : 1;
/** The session store's delay per call, standing in for a network round trip. */
const STORE_DELAY_MS = Number(process.env.FEEDBACK_INSIGHTS_STORE_DELAY_MS ?? "2");
const SESSIONS = 50;
const CALLS_PER_SESSION_PER_MINUTE = 60;
const RESULTS = path.resolve(__dirname, "../../../perf-results/feedback-insights-routes.json");
const TARGETS = { p95Ms: 300, p99Ms: 1000 };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const elapsedMs = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;

let env: ApiEnv;

beforeAll(async () => {
  env = await apiEnv();
  // The process container the route handlers use, with the configured store delay.
  const config = readRuntimeConfig(process.env);
  if (!config.ok) throw new Error("configuration refused");
  processSingleton("stand-in-container", () =>
    createContainer(config.value, { feedbackStoreDelay: () => sleep(STORE_DELAY_MS) }),
  );
  setLogDestination({ write: () => undefined });
});

afterAll(async () => {
  setLogDestination(undefined);
  await env.cleanup();
});

interface Session {
  readonly cookie: string;
  readonly findingId: FindingId;
}

/** Every made-up session's report holds one finding, as findings-report's extract answers it. */
function reportsFor(sessions: Map<string, FindingId>) {
  const container = getContainer();
  const real = container.findingsReport.consentedExtract.bind(container.findingsReport);
  jest
    .spyOn(container.findingsReport, "consentedExtract")
    .mockImplementation(async (sid: SessionId) => {
      const own = sessions.get(sid);
      return own ? ok({ findings: [finding(own)] }) : real(sid);
    });
}

async function oneCall(session: Session, turn: number): Promise<Response> {
  switch (turn % 4) {
    case 0:
      return call(ratingRoute.PUT, "PUT", `/findings/${session.findingId}/rating`, {
        cookie: session.cookie,
        params: { findingId: session.findingId },
        json: { rating: "helpful" },
      });
    case 1:
      return call(ratingRoute.DELETE, "DELETE", `/findings/${session.findingId}/rating`, {
        cookie: session.cookie,
        params: { findingId: session.findingId },
      });
    case 2:
      return call(planRoute.PUT, "PUT", "/plan", {
        cookie: session.cookie,
        json: { answer: "not-decided" },
      });
    default:
      return call(insuranceRoute.POST, "POST", "/insurance-interest", { cookie: session.cookie });
  }
}

describe(`feedback route load (${FORM}: ${MINUTES} min, ${SESSIONS} sessions)`, () => {
  it("records p95 and p99 against 300 ms and 1 s, and the 429 count", async () => {
    const sessions: Session[] = [];
    const bySession = new Map<string, FindingId>();
    for (let i = 0; i < SESSIONS; i += 1) {
      // The skeleton's session cookie is the session ID itself, as in the route tests.
      const cookie = await openSession();
      const findingId = newId("FindingId");
      sessions.push({ cookie, findingId });
      bySession.set(cookie, findingId);
    }
    reportsFor(bySession);

    const perMinute = SESSIONS * CALLS_PER_SESSION_PER_MINUTE;
    const gapMs = 60_000 / perMinute;
    const total = perMinute * MINUTES;
    const durations: number[] = [];
    const statuses = new Map<number, number>();
    const pending: Promise<void>[] = [];
    const runStart = process.hrtime.bigint();
    for (let n = 0; n < total; n += 1) {
      const dueAt = n * gapMs;
      const wait = dueAt - elapsedMs(runStart);
      if (wait > 0) await sleep(wait);
      const session = sessions[n % SESSIONS];
      const turn = Math.floor(n / SESSIONS);
      const started = process.hrtime.bigint();
      pending.push(
        oneCall(session, turn).then((response) => {
          durations.push(elapsedMs(started));
          statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
        }),
      );
    }
    await Promise.all(pending);
    const runMs = elapsedMs(runStart);

    const p95 = percentile(durations, 95) ?? 0;
    const p99 = percentile(durations, 99) ?? 0;
    const results = {
      form: FORM,
      minutes: MINUTES,
      sessions: SESSIONS,
      storeDelayMs: STORE_DELAY_MS,
      calls: durations.length,
      callsPerMinute: Math.round((durations.length / runMs) * 60_000),
      p95Ms: Math.round(p95 * 10) / 10,
      p99Ms: Math.round(p99 * 10) / 10,
      rateLimited: statuses.get(429) ?? 0,
      statuses: Object.fromEntries([...statuses.entries()].sort(([a], [b]) => a - b)),
      targets: TARGETS,
      meetsP95: p95 <= TARGETS.p95Ms,
      meetsP99: p99 <= TARGETS.p99Ms,
      finishedAt: new Date().toISOString(),
    };
    mkdirSync(path.dirname(RESULTS), { recursive: true });
    writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
    console.log(`feedback route load: ${JSON.stringify(results)}`);

    expect(durations).toHaveLength(total);
    for (const status of statuses.keys()) expect([204, 404, 429]).toContain(status);
  });
});
