// GET /api/first-look (W26; CN-FU2; D-US14; NFR7.1, NFR7.6). The synthetic bill is read with
// high confidence, so its first run is full and publishes no first look: the 200 case uses a
// spy on findings-report; every error case runs against the real units.
import * as firstLookRoute from "@/app/api/first-look/route";

jest.mock("@/contracts/server/routes/boundary", () =>
  jest.requireActual<typeof import("./boundaryCapture")>("./boundaryCapture").mockModule(),
);

import { fail } from "@/contracts/server/errors/result";
import { FirstLook } from "@/contracts/server/schemas/shapes";
import { getContainer } from "@/contracts/standins/container";
import { apiEnv, call, type ApiEnv } from "../../contracts/api/helpers";
import { giveConsent, openSession, startSession } from "../../contracts/api/journey";
import {
  expectError,
  expectJson,
  expectThinRoute,
  preparing,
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

const get = (cookie?: string, query?: string) =>
  call(firstLookRoute.GET, "GET", "/first-look", { cookie, query });

const LOOK = { count: 2, topics: ["Room charges", "Pharmacy"], largestCategories: [] };

describe("GET /api/first-look", () => {
  it("answers 200 with the count and topics only, in the documented shape", async () => {
    const cookie = await processedSession();
    const read = jest
      .spyOn(getContainer().findingsReport, "firstLook")
      .mockResolvedValue({ ok: true, value: LOOK });
    const body = await expectJson(await get(cookie));
    expect(body).toEqual(LOOK);
    expect(FirstLook.safeParse(body).success).toBe(true);
    expect(read).toHaveBeenCalledWith(cookie);
  });

  it("answers 404 when the run published no first look and the job is not running", async () => {
    const cookie = await processedSession();
    await expectError(await get(cookie), 404, "NOT_FOUND");
  });

  it("answers 409 JOB_RUNNING while the first run is still preparing", async () => {
    const cookie = await openSession();
    preparing();
    await expectError(await get(cookie), 409, "JOB_RUNNING");
  });

  it("answers 401 and 403 GATE_NOT_PASSED before every gate", async () => {
    await expectError(await get(), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(await get(fresh), 403, "GATE_NOT_PASSED");
    await giveConsent(fresh);
    await expectError(await get(fresh), 403, "GATE_NOT_PASSED");
  });

  it("answers 422 for an unexpected query and 503 from a failing unit without its reason", async () => {
    const cookie = await processedSession();
    await expectError(await get(cookie, "?all=true"), 422, "VALIDATION_FAILED");
    jest
      .spyOn(getContainer().findingsReport, "firstLook")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(await get(cookie), 503, "STORE_UNAVAILABLE", [UNIT_REASON]);
  });

  it("is built with every gate, no Origin check and no rateLimit hook (NFR7.6)", () => {
    expectThinRoute(firstLookRoute.GET, false);
    expect(routeOf("/first-look", "GET").doc.errors).not.toContain("RATE_LIMITED");
  });
});
