// PUT /api/findings/{findingId}/mark (W26; CN-FU2; FR11.1; NFR7.1, NFR7.6). "Will ask" and
// "Not pursuing" are recorded and answered 204 with no re-run. The synthetic bill gives no
// finding, so the 204 case spies on findings-report; the errors run against the real units.
import * as markRoute from "@/app/api/findings/[findingId]/mark/route";

jest.mock("@/contracts/server/routes/boundary", () =>
  jest.requireActual<typeof import("./boundaryCapture")>("./boundaryCapture").mockModule(),
);

import { fail } from "@/contracts/server/errors/result";
import { getContainer } from "@/contracts/standins/container";
import { apiEnv, call, FOREIGN, type ApiEnv } from "../../contracts/api/helpers";
import { startSession } from "../../contracts/api/journey";
import {
  expectEmpty,
  expectError,
  expectThinRoute,
  processedSession,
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

const FINDING = `fnd_${"B".repeat(22)}`;

const put = (
  cookie: string | undefined,
  json: unknown,
  findingId = FINDING,
  origin?: string | null,
) =>
  call(markRoute.PUT, "PUT", `/findings/${findingId}/mark`, {
    cookie,
    params: { findingId },
    json,
    origin,
  });

describe("PUT /api/findings/{findingId}/mark", () => {
  it.each([["will-ask"], ["not-pursuing"]])(
    'records "%s", answers 204 with no body and queues no re-run',
    async (mark) => {
      const cookie = await processedSession();
      const container = getContainer();
      const setMark = jest
        .spyOn(container.findingsReport, "setMark")
        .mockResolvedValue({ ok: true, value: undefined });
      const startJob = jest.spyOn(container.caseProcessing, "startJob");
      await expectEmpty(await put(cookie, { mark }), 204);
      expect(setMark).toHaveBeenCalledWith({ sessionId: cookie, findingId: FINDING, mark });
      expect(startJob).not.toHaveBeenCalled();
    },
  );

  it("answers 404 for a finding the session's report does not hold", async () => {
    const cookie = await processedSession();
    await expectError(await put(cookie, { mark: "will-ask" }), 404, "NOT_FOUND");
  });

  it("refuses a mark from another site or with no Origin with 403 ORIGIN_REJECTED", async () => {
    const cookie = await processedSession();
    const setMark = jest.spyOn(getContainer().findingsReport, "setMark");
    await expectError(
      await put(cookie, { mark: "will-ask" }, FINDING, FOREIGN),
      403,
      "ORIGIN_REJECTED",
    );
    await expectError(
      await put(cookie, { mark: "will-ask" }, FINDING, null),
      403,
      "ORIGIN_REJECTED",
    );
    expect(setMark).not.toHaveBeenCalled();
  });

  it("answers 401 and 403 GATE_NOT_PASSED", async () => {
    await expectError(await put(undefined, { mark: "will-ask" }), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(await put(fresh, { mark: "will-ask" }), 403, "GATE_NOT_PASSED");
  });

  it.each([
    ["a mark not offered", { mark: "maybe" }, FINDING],
    ["an extra field", { mark: "will-ask", why: "x" }, FINDING],
    ["no body field", {}, FINDING],
    ["a malformed finding ID", { mark: "will-ask" }, "finding-1"],
  ])("answers 422 for %s (strict schema)", async (_label, json, findingId) => {
    const cookie = await processedSession();
    await expectError(await put(cookie, json, findingId), 422, "VALIDATION_FAILED");
  });

  it("answers 503 from a failing findings-report without its reason", async () => {
    const cookie = await processedSession();
    jest
      .spyOn(getContainer().findingsReport, "setMark")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(await put(cookie, { mark: "will-ask" }), 503, "STORE_UNAVAILABLE", [
      UNIT_REASON,
    ]);
  });

  it("is built with every gate, the Origin check and no rateLimit hook (NFR7.6)", () => {
    expectThinRoute(markRoute.PUT, true);
    const { doc } = routeOf("/findings/{findingId}/mark", "PUT");
    expect(doc.errors).not.toContain("RATE_LIMITED");
    expect(doc.errors).not.toContain("JOB_RUNNING");
  });
});
