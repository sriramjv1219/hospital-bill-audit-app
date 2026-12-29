// GET and PUT /api/case (W26; CN-FU2; NFR7.1, NFR7.2, NFR7.6; S29). Called in-process with
// standard Requests against the real units, with spies only where a state cannot be reached with
// the synthetic bill. Every bill is synthetic.
import * as caseRoute from "@/app/api/case/route";

jest.mock("@/contracts/server/routes/boundary", () =>
  jest.requireActual<typeof import("./boundaryCapture")>("./boundaryCapture").mockModule(),
);
import { fail } from "@/contracts/server/errors/result";
import { getContainer } from "@/contracts/standins/container";
import { apiEnv, call, FOREIGN, settle, type ApiEnv } from "../../contracts/api/helpers";
import { giveConsent, openSession, startSession } from "../../contracts/api/journey";
import {
  expectEmpty,
  expectError,
  expectJson,
  preparing,
  processedSession,
  expectThinRoute,
  routeOf,
  UNIT_REASON,
} from "./routeHarness";

let env: ApiEnv;
beforeEach(async () => {
  env = await apiEnv();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await env.cleanup();
});

const put = (cookie: string | undefined, json: unknown, origin?: string | null) =>
  call(caseRoute.PUT, "PUT", "/case", { cookie, json, origin });

describe("GET /api/case", () => {
  it("answers 200 with the case details read from the synthetic bill", async () => {
    const cookie = await processedSession();
    const body = await expectJson(await call(caseRoute.GET, "GET", "/case", { cookie }));
    expect(body).toMatchObject({
      hospitalName: { value: "Sample Care Hospital (synthetic)", confirmed: false },
      billStage: "at-discharge",
      billStageMismatch: expect.any(Boolean),
    });
  });

  it("answers 401 with no session and 403 GATE_NOT_PASSED before the gates", async () => {
    await expectError(await call(caseRoute.GET, "GET", "/case"), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(
      await call(caseRoute.GET, "GET", "/case", { cookie: fresh }),
      403,
      "GATE_NOT_PASSED",
    );
    await giveConsent(fresh);
    await expectError(
      await call(caseRoute.GET, "GET", "/case", { cookie: fresh }),
      403,
      "GATE_NOT_PASSED",
    );
  });

  it("answers 404 before any bill is read, and 409 JOB_RUNNING while the job prepares it", async () => {
    const cookie = await openSession();
    await expectError(await call(caseRoute.GET, "GET", "/case", { cookie }), 404, "NOT_FOUND");
    preparing();
    await expectError(await call(caseRoute.GET, "GET", "/case", { cookie }), 409, "JOB_RUNNING");
  });

  it("answers 422 for an unexpected query and 503 from a failing unit without its reason", async () => {
    const cookie = await processedSession();
    await expectError(
      await call(caseRoute.GET, "GET", "/case", { cookie, query: "?x=1" }),
      422,
      "VALIDATION_FAILED",
    );
    jest
      .spyOn(getContainer().billAnalysis, "viewCase")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(
      await call(caseRoute.GET, "GET", "/case", { cookie }),
      503,
      "STORE_UNAVAILABLE",
      [UNIT_REASON],
    );
  });

  it("needs no Origin on the read", async () => {
    const cookie = await processedSession();
    await expectJson(await call(caseRoute.GET, "GET", "/case", { cookie, origin: null }));
  });
});

describe("PUT /api/case", () => {
  it("records a confirmation, answers 202 with no body and re-runs from the check step", async () => {
    const cookie = await processedSession();
    const startJob = jest.spyOn(getContainer().caseProcessing, "startJob");
    await expectEmpty(await put(cookie, { hospitalName: "Sample Care Hospital (synthetic)" }), 202);
    expect(startJob).toHaveBeenCalledTimes(1);
    expect(startJob.mock.calls[0]![0]).toEqual({ sessionId: cookie, from: "checks" });
    await settle(cookie);
    const view = await expectJson(await call(caseRoute.GET, "GET", "/case", { cookie }));
    expect(view.hospitalName).toMatchObject({ confirmed: true });
  });

  it("re-runs from the bill model when the stay answer changes", async () => {
    const cookie = await processedSession();
    const startJob = jest.spyOn(getContainer().caseProcessing, "startJob");
    await expectEmpty(await put(cookie, { billStage: "already-paid" }), 202);
    expect(startJob.mock.calls[0]![0]).toEqual({ sessionId: cookie, from: "bill-model" });
  });

  it("S29: refuses a PUT from another site, or with no Origin, with 403 ORIGIN_REJECTED", async () => {
    const cookie = await processedSession();
    const apply = jest.spyOn(getContainer().billAnalysis, "applyCaseConfirmation");
    await expectError(await put(cookie, { hospitalName: "x" }, FOREIGN), 403, "ORIGIN_REJECTED");
    await expectError(await put(cookie, { hospitalName: "x" }, null), 403, "ORIGIN_REJECTED");
    expect(apply).not.toHaveBeenCalled();
  });

  it("answers 401 with no session and 403 GATE_NOT_PASSED before the gates", async () => {
    await expectError(await put(undefined, { hospitalName: "x" }), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(await put(fresh, { hospitalName: "x" }), 403, "GATE_NOT_PASSED");
  });

  it.each([
    ["an unknown field", { hospitalName: "x", extra: true }],
    ["an empty name", { hospitalName: "" }],
    ["a date not in calendar form", { admissionDate: "01/11/2026" }],
    ["a treatment type not offered", { treatmentType: "urgent" }],
  ])("answers 422 for %s (strict schema)", async (_label, json) => {
    const cookie = await processedSession();
    await expectError(await put(cookie, json), 422, "VALIDATION_FAILED");
  });

  it("answers 404 when no bill has been read", async () => {
    const cookie = await openSession();
    await expectError(await put(cookie, { hospitalName: "x" }), 404, "NOT_FOUND");
  });

  it("queues no follow-up before processing has started (CN-CP6)", async () => {
    const cookie = await openSession();
    const container = getContainer();
    jest.spyOn(container.billAnalysis, "applyCaseConfirmation").mockResolvedValue({
      ok: true,
      value: undefined,
    });
    const startJob = jest.spyOn(container.caseProcessing, "startJob");
    await expectEmpty(await put(cookie, { hospitalName: "x" }), 202);
    expect(startJob).not.toHaveBeenCalled();
  });

  it("answers the startJob code when the follow-up cannot be queued, never JOB_RUNNING", async () => {
    const cookie = await processedSession();
    jest
      .spyOn(getContainer().caseProcessing, "startJob")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(await put(cookie, { hospitalName: "x" }), 503, "STORE_UNAVAILABLE", [
      UNIT_REASON,
    ]);
    expect(routeOf("/case", "PUT").doc.errors).not.toContain("JOB_RUNNING");
  });

  it("answers 503 from a failing bill-analysis without its reason", async () => {
    const cookie = await processedSession();
    jest
      .spyOn(getContainer().billAnalysis, "applyCaseConfirmation")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(await put(cookie, { hospitalName: "x" }), 503, "STORE_UNAVAILABLE", [
      UNIT_REASON,
    ]);
  });

  it("is built with every gate, the Origin check on the write and no rateLimit hook (NFR7.6)", () => {
    expectThinRoute(caseRoute.GET, false);
    expectThinRoute(caseRoute.PUT, true);
    expect(routeOf("/case", "PUT").doc.errors).not.toContain("RATE_LIMITED");
  });
});
