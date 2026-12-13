// feedback-insights plan Step 12: the four feedback routes through the real app/api route modules
// and the process container (C1; security-design section 4; NFR7.4, NFR7.5, NFR7.9; CN-37, CN-38).
// Synthetic data only: made-up IDs, no bill content.
import * as insuranceRoute from "@/app/api/insurance-interest/route";
import * as planRoute from "@/app/api/plan/route";
import * as ratingRoute from "@/app/api/findings/[findingId]/rating/route";
import type { FindingId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { getContainer } from "@/contracts/standins/container";
import { FEEDBACK_MAX_BODY_BYTES } from "@/contracts/standins/familyApi";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { apiEnv, call, FOREIGN, jsonOf, type ApiEnv } from "@/tests/unit/contracts/api/helpers";
import { giveConsent, openSession, startSession } from "@/tests/unit/contracts/api/journey";
import { caseWith, finding } from "../logicHarness";

let env: ApiEnv;
beforeEach(async () => {
  env = await apiEnv();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await env.cleanup();
});

/** Makes `findingIds` the session's report findings, as findings-report's extract answers them. */
function reportWith(sessionId: string, findingIds: FindingId[]) {
  const real = getContainer().findingsReport.consentedExtract.bind(getContainer().findingsReport);
  jest
    .spyOn(getContainer().findingsReport, "consentedExtract")
    .mockImplementation(async (sid: SessionId) =>
      sid === sessionId ? ok({ findings: findingIds.map(finding) }) : real(sid),
    );
}

const rate = (cookie: string | undefined, findingId: string, json: unknown, origin?: string) =>
  call(ratingRoute.PUT, "PUT", `/findings/${findingId}/rating`, {
    cookie,
    params: { findingId },
    json,
    ...(origin ? { origin } : {}),
  });
const clear = (cookie: string, findingId: string) =>
  call(ratingRoute.DELETE, "DELETE", `/findings/${findingId}/rating`, {
    cookie,
    params: { findingId },
  });
const plan = (cookie: string, json: unknown) =>
  call(planRoute.PUT, "PUT", "/plan", { cookie, json });
const interest = (cookie: string) =>
  call(insuranceRoute.POST, "POST", "/insurance-interest", { cookie });

describe("the feedback routes", () => {
  it("PUT and DELETE rating answer 204; another session's finding is 404", async () => {
    const cookie = await openSession();
    const other = await openSession();
    const findingId = newId("FindingId");
    reportWith(cookie, [findingId]);
    const saved = await rate(cookie, findingId, { rating: "wrong", fixedReason: "amount-wrong" });
    expect(saved.status).toBe(204);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    expect((await clear(cookie, findingId)).status).toBe(204);
    expect((await clear(cookie, findingId)).status).toBe(204);
    const foreign = await rate(other, findingId, { rating: "helpful" });
    expect(foreign.status).toBe(404);
    expect((await jsonOf(foreign)).code).toBe("NOT_FOUND");
    expect((await clear(other, findingId)).status).toBe(404);
  });

  it("PUT /plan answers 204, and 422 for an unknown code", async () => {
    const cookie = await openSession();
    expect((await plan(cookie, { answer: "not-decided" })).status).toBe(204);
    const unknown = await plan(cookie, { answer: "withhold-payment" });
    expect(unknown.status).toBe(422);
    expect((await jsonOf(unknown)).code).toBe("VALIDATION_FAILED");
  });

  it("POST /insurance-interest answers 204 whether counted or not", async () => {
    const cookie = await openSession();
    const c = getContainer();
    jest.spyOn(c.billAnalysis, "viewCase").mockResolvedValue(ok(caseWith("cashless")));
    expect((await interest(cookie)).status).toBe(204);
    expect((await interest(cookie)).status).toBe(204);
    const selfPay = await openSession();
    jest.spyOn(c.billAnalysis, "viewCase").mockResolvedValue(ok(caseWith("self-pay")));
    expect((await interest(selfPay)).status).toBe(204);
  });

  it("refuses a foreign Origin with 403 before the session is read, and no cookie with 401", async () => {
    const cookie = await openSession();
    const resolve = jest.spyOn(getContainer().sessionPrivacy, "resolveSession");
    const foreign = await call(planRoute.PUT, "PUT", "/plan", {
      cookie,
      origin: FOREIGN,
      json: { answer: "not-decided" },
    });
    expect(foreign.status).toBe(403);
    expect((await jsonOf(foreign)).code).toBe("ORIGIN_REJECTED");
    expect(resolve).not.toHaveBeenCalled();
    const none = await call(insuranceRoute.POST, "POST", "/insurance-interest", {});
    expect(none.status).toBe(401);
    expect(none.headers.get("cache-control")).toBe("no-store");
  });

  it("needs both gates", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const refused = await plan(cookie, { answer: "not-decided" });
    expect(refused.status).toBe(403);
    expect((await jsonOf(refused)).code).toBe("GATE_NOT_PASSED");
  });

  it("answers 422 for a body over 1 KB, an extra field, an unknown code and a bad finding ID", async () => {
    const cookie = await openSession();
    const findingId = newId("FindingId");
    reportWith(cookie, [findingId]);
    const big = { answer: "not-decided", pad: "x".repeat(FEEDBACK_MAX_BODY_BYTES) };
    const responses = [
      await plan(cookie, big),
      await plan(cookie, { answer: "not-decided", extra: true }),
      await rate(cookie, findingId, { rating: "great" }),
      await rate(cookie, "fnd_bad", { rating: "helpful" }),
      await rate(cookie, findingId, { rating: "helpful", fixedReason: "too-small" }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(422);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect((await jsonOf(response)).code).toBe("VALIDATION_FAILED");
    }
  });

  it("answers 429 RATE_LIMITED to the 61st call in a minute; invalid bodies count too", async () => {
    const cookie = await openSession();
    for (let i = 0; i < 30; i += 1)
      expect((await plan(cookie, { answer: "nope" })).status).toBe(422);
    for (let i = 0; i < 30; i += 1)
      expect((await plan(cookie, { answer: "not-decided" })).status).toBe(204);
    const limited = await interest(cookie);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect((await jsonOf(limited)).code).toBe("RATE_LIMITED");
    const another = await openSession();
    expect((await plan(another, { answer: "not-decided" })).status).toBe(204);
  });

  it("logs feedback.call with its operation and duration only (CN-38)", async () => {
    const logs = captureLogs();
    try {
      const cookie = await openSession();
      await plan(cookie, { answer: "talk-to-billing-desk" });
      const lines = logs.lines().filter((l) => l.event === "feedback.call");
      expect(lines).toHaveLength(1);
      expect(Object.keys(lines[0]).sort()).toEqual([
        "durationMs",
        "event",
        "feedbackOperation",
        "level",
        "time",
      ]);
      expect(lines[0].feedbackOperation).toBe("recordPlan");
      expect(logs.raw()).not.toContain(cookie);
      expect(logs.raw()).not.toContain("talk-to-billing-desk");
    } finally {
      logs.stop();
    }
  });

  it("adds the outcome code to feedback.call when the call fails (monitoring-design)", async () => {
    const logs = captureLogs();
    try {
      const cookie = await openSession();
      const findingId = newId("FindingId");
      expect((await rate(cookie, findingId, { rating: "helpful" })).status).toBe(404);
      const lines = logs.lines().filter((l) => l.event === "feedback.call");
      expect(lines).toEqual([
        expect.objectContaining({ feedbackOperation: "rateFinding", code: "NOT_FOUND" }),
      ]);
      expect(logs.raw()).not.toContain(findingId);
    } finally {
      logs.stop();
    }
  });
});
