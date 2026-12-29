// GET /api/lines and PATCH /api/lines/{lineId} (W26; CN-FU2, CN-FU6; NFR7.1, NFR7.2, NFR7.6;
// S30, S31 and W26 step 4). Against the real units with the synthetic bill.
import * as lineRoute from "@/app/api/lines/[lineId]/route";
import * as linesRoute from "@/app/api/lines/route";

jest.mock("@/contracts/server/routes/boundary", () =>
  jest.requireActual<typeof import("./boundaryCapture")>("./boundaryCapture").mockModule(),
);

import { fail } from "@/contracts/server/errors/result";
import { getContainer } from "@/contracts/standins/container";
import type { CorrectionId } from "@/contracts/types/ids";
import { apiEnv, call, FOREIGN, settle, type ApiEnv } from "../../contracts/api/helpers";
import { openSession, startSession } from "../../contracts/api/journey";
import {
  expectEmpty,
  expectError,
  expectJson,
  expectThinRoute,
  preparing,
  processedSession,
  routeOf,
  UNIT_REASON,
} from "./routeHarness";

interface Shown {
  readonly lineId: string;
  readonly netAmount?: { value: string; confirmed: boolean };
  readonly confirmed: boolean;
  readonly correctedByUser: boolean;
}

let env: ApiEnv;
beforeEach(async () => {
  env = await apiEnv();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await env.cleanup();
});

const UNKNOWN_LINE = `lin_${"A".repeat(22)}`;

async function linesOf(cookie: string): Promise<Shown[]> {
  const body = await expectJson(await call(linesRoute.GET, "GET", "/lines", { cookie }));
  return body.lines as Shown[];
}

const patch = (cookie: string | undefined, lineId: string, json: unknown, origin?: string | null) =>
  call(lineRoute.PATCH, "PATCH", `/lines/${lineId}`, { cookie, params: { lineId }, json, origin });

describe("GET /api/lines", () => {
  it("answers 200 with the lines as read and what is left to confirm", async () => {
    const cookie = await processedSession();
    const body = await expectJson(await call(linesRoute.GET, "GET", "/lines", { cookie }));
    expect((body.lines as Shown[]).length).toBe(4);
    expect(body).toMatchObject({ unreadLines: expect.any(Array), toConfirm: expect.any(Array) });
  });

  it("S30: answers 409 JOB_RUNNING while the job is still preparing the lines", async () => {
    const cookie = await openSession();
    preparing();
    await expectError(await call(linesRoute.GET, "GET", "/lines", { cookie }), 409, "JOB_RUNNING");
  });

  it("answers 404 when nothing has been read and the job is not running", async () => {
    const cookie = await openSession();
    await expectError(await call(linesRoute.GET, "GET", "/lines", { cookie }), 404, "NOT_FOUND");
  });

  it("answers 401, 403 GATE_NOT_PASSED, 422 and 503 as documented", async () => {
    await expectError(await call(linesRoute.GET, "GET", "/lines"), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(
      await call(linesRoute.GET, "GET", "/lines", { cookie: fresh }),
      403,
      "GATE_NOT_PASSED",
    );
    const cookie = await processedSession();
    await expectError(
      await call(linesRoute.GET, "GET", "/lines", { cookie, query: "?page=2" }),
      422,
      "VALIDATION_FAILED",
    );
    jest
      .spyOn(getContainer().billAnalysis, "viewLines")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(
      await call(linesRoute.GET, "GET", "/lines", { cookie }),
      503,
      "STORE_UNAVAILABLE",
      [UNIT_REASON],
    );
  });
});

describe("PATCH /api/lines/{lineId}", () => {
  it('S31, W26 step 4: "184000" answers 202, stores 184,000 paise and reads back as "1840.00"', async () => {
    const cookie = await processedSession();
    const [first] = await linesOf(cookie);
    const startJob = jest.spyOn(getContainer().caseProcessing, "startJob");
    await expectEmpty(
      await patch(cookie, first!.lineId, { field: "netAmount", newValue: "184000" }),
      202,
    );
    expect(startJob.mock.calls[0]![0]).toEqual({ sessionId: cookie, from: "checks" });
    await settle(cookie);
    const after = (await linesOf(cookie)).find((l) => l.lineId === first!.lineId)!;
    expect(after.netAmount).toMatchObject({ value: "1840.00", confirmed: true });
    expect(after.correctedByUser).toBe(true);
  });

  it.each([["1,840"], ["1840.00"], ["1.250"], ["₹1840"], [""]])(
    'S31: refuses the money text "%s" with 422 (paise only, CN-FU6)',
    async (newValue) => {
      const cookie = await processedSession();
      const [first] = await linesOf(cookie);
      await expectError(
        await patch(cookie, first!.lineId, { field: "netAmount", newValue }),
        422,
        "VALIDATION_FAILED",
      );
      const still = (await linesOf(cookie)).find((l) => l.lineId === first!.lineId)!;
      expect(still.netAmount).toMatchObject({ value: "7500.00", confirmed: false });
    },
  );

  it('S31: a shown "7500.00" sent back as "750000" is recorded as a confirmation, not a correction', async () => {
    const cookie = await processedSession();
    const [first] = await linesOf(cookie);
    await expectEmpty(
      await patch(cookie, first!.lineId, { field: "netAmount", newValue: "750000" }),
      202,
    );
    await settle(cookie);
    const after = (await linesOf(cookie)).find((l) => l.lineId === first!.lineId)!;
    expect(after.netAmount).toMatchObject({ value: "7500.00", confirmed: true });
    expect(after.correctedByUser).toBe(false);
  });

  it("refuses a change from another site or with no Origin with 403 ORIGIN_REJECTED", async () => {
    const cookie = await processedSession();
    const [first] = await linesOf(cookie);
    const apply = jest.spyOn(getContainer().billAnalysis, "applyLineCorrection");
    const json = { field: "netAmount", newValue: "100" };
    await expectError(await patch(cookie, first!.lineId, json, FOREIGN), 403, "ORIGIN_REJECTED");
    await expectError(await patch(cookie, first!.lineId, json, null), 403, "ORIGIN_REJECTED");
    expect(apply).not.toHaveBeenCalled();
  });

  it("answers 401 and 403 GATE_NOT_PASSED", async () => {
    const json = { field: "netAmount", newValue: "100" };
    await expectError(await patch(undefined, UNKNOWN_LINE, json), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(await patch(fresh, UNKNOWN_LINE, json), 403, "GATE_NOT_PASSED");
  });

  it.each([
    ["a malformed line ID", "line-1", { field: "netAmount", newValue: "100" }],
    ["a field that cannot be corrected", UNKNOWN_LINE, { field: "category", newValue: "100" }],
    ["an extra field", UNKNOWN_LINE, { field: "netAmount", newValue: "100", note: "x" }],
  ])("answers 422 for %s (strict schema)", async (_label, lineId, json) => {
    const cookie = await processedSession();
    await expectError(await patch(cookie, lineId, json), 422, "VALIDATION_FAILED");
  });

  it("answers 404 for a line the session does not hold", async () => {
    const cookie = await processedSession();
    await expectError(
      await patch(cookie, UNKNOWN_LINE, { field: "netAmount", newValue: "100" }),
      404,
      "NOT_FOUND",
    );
  });

  it("queues no follow-up before processing has started (CN-CP6)", async () => {
    const cookie = await openSession();
    const container = getContainer();
    jest.spyOn(container.billAnalysis, "applyLineCorrection").mockResolvedValue({
      ok: true,
      value: { correctionId: `cor_${"C".repeat(22)}` as CorrectionId },
    });
    const startJob = jest.spyOn(container.caseProcessing, "startJob");
    await expectEmpty(
      await patch(cookie, UNKNOWN_LINE, { field: "netAmount", newValue: "100" }),
      202,
    );
    expect(startJob).not.toHaveBeenCalled();
  });

  it("answers the startJob code on a failed follow-up and 503 from a failing bill-analysis", async () => {
    const cookie = await processedSession();
    const [first] = await linesOf(cookie);
    const container = getContainer();
    const startJob = jest
      .spyOn(container.caseProcessing, "startJob")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    const json = { field: "netAmount", newValue: "100" };
    await expectError(await patch(cookie, first!.lineId, json), 503, "STORE_UNAVAILABLE", [
      UNIT_REASON,
    ]);
    startJob.mockRestore();
    jest
      .spyOn(container.billAnalysis, "applyLineCorrection")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(await patch(cookie, first!.lineId, json), 503, "STORE_UNAVAILABLE", [
      UNIT_REASON,
    ]);
    expect(routeOf("/lines/{lineId}", "PATCH").doc.errors).not.toContain("JOB_RUNNING");
  });

  it("passes newValue to bill-analysis unchanged (W26 step 4)", async () => {
    const cookie = await processedSession();
    const [first] = await linesOf(cookie);
    const apply = jest.spyOn(getContainer().billAnalysis, "applyLineCorrection");
    await patch(cookie, first!.lineId, { field: "netAmount", newValue: "-15000" });
    expect(apply.mock.calls[0]![0]).toEqual({
      sessionId: cookie,
      lineId: first!.lineId,
      field: "netAmount",
      newValue: "-15000",
    });
  });
});

describe("the boundary of the two lines routes", () => {
  it("is built with every gate, the Origin check on the write and no rateLimit hook (NFR7.6)", () => {
    expectThinRoute(linesRoute.GET, false);
    expectThinRoute(lineRoute.PATCH, true);
    expect(routeOf("/lines/{lineId}", "PATCH").doc.errors).not.toContain("RATE_LIMITED");
  });
});
