// Step 44: failures the route boundary raises itself are each counted once by the outcome hook,
// and a resolve STORE_UNAVAILABLE is counted as failed (observability-design sections 2 and 7,
// review-01 R-04), through the real app/api route modules and the wired unit. Synthetic sessions
// only.
import * as consentRoute from "@/app/api/consent/route";
import * as statusRoute from "@/app/api/session/status/route";
import { fail } from "@/contracts/server/errors/result";
import { getContainer } from "@/contracts/standins/container";
import { TEXT_VERSIONS } from "@/text/catalogue";
import { apiEnv, call, FOREIGN, type ApiEnv } from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";
import { captureLogs } from "../../contracts/harness/logCapture";

let env: ApiEnv;
beforeEach(async () => (env = await apiEnv()));
afterEach(async () => {
  jest.restoreAllMocks();
  await env.cleanup();
});

const unit = () => getContainer().sessionPrivacyUnit;

/** The calls and failed calls counted since the last read, every minute taken. */
async function counted(): Promise<{ calls: number; failed: number }> {
  await new Promise((r) => setTimeout(r, 20));
  const taken = await unit().store.takeCalls(Number.MAX_SAFE_INTEGER);
  if (!taken.ok) throw new Error("takeCalls");
  return {
    calls: taken.value.reduce((n, m) => n + m.calls, 0),
    failed: taken.value.reduce((n, m) => n + m.failed, 0),
  };
}

const CONSENT = {
  noticeShown: true,
  processingConsent: true,
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
};

describe("the outcome hook on the boundary's own failures (R-04)", () => {
  it("counts a foreign Origin, a resolve STORE_UNAVAILABLE, an over-limit call and an oversized body once each", async () => {
    const cookie = await openSession();
    await counted();

    const foreign = await call(consentRoute.POST, "POST", "/consent", {
      cookie,
      origin: FOREIGN,
      json: CONSENT,
    });
    expect(foreign.status).toBe(403);
    expect(await counted()).toEqual({ calls: 1, failed: 0 });

    const oversized = await call(consentRoute.POST, "POST", "/consent", {
      cookie,
      json: { ...CONSENT, padding: "x".repeat(8_192) },
    });
    expect(oversized.status).toBeGreaterThanOrEqual(400);
    expect(oversized.status).toBeLessThan(500);
    expect(await counted()).toEqual({ calls: 1, failed: 0 });

    const spy = jest
      .spyOn(getContainer().sessionPrivacy, "resolveSession")
      .mockResolvedValueOnce(fail("STORE_UNAVAILABLE", "synthetic outage"));
    const outage = await call(statusRoute.GET, "GET", "/session/status", { cookie });
    expect(outage.status).toBe(503);
    expect(await counted()).toEqual({ calls: 1, failed: 1 });
    spy.mockRestore();

    let last = 0;
    for (let i = 0; i < 61; i += 1) {
      const response = await call(consentRoute.POST, "POST", "/consent", { cookie, json: CONSENT });
      last = response.status;
    }
    expect(last).toBe(429);
    expect(await counted()).toEqual({ calls: 61, failed: 0 });
  });

  it("writes no session ID in the boundary's failure lines", async () => {
    const logs = captureLogs();
    try {
      const cookie = await openSession();
      await call(consentRoute.POST, "POST", "/consent", { cookie, origin: FOREIGN, json: CONSENT });
      jest
        .spyOn(getContainer().sessionPrivacy, "resolveSession")
        .mockResolvedValueOnce(fail("STORE_UNAVAILABLE", "synthetic outage"));
      await call(statusRoute.GET, "GET", "/session/status", { cookie });
      await new Promise((r) => setTimeout(r, 20));
      expect(logs.raw()).not.toContain(cookie);
    } finally {
      logs.stop();
    }
  });
});
