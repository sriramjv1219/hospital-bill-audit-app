// GET /api/letters/{letterType} (W26; CN-FU2; FR9.4; NFR7.1, NFR7.6). A letter is generated for
// the current findings and never stored; the audience's `patientDeceased` comes from the session's
// declaration, as for /report. The synthetic bill gives no finding, so no letter is offered (422);
// the 200 case spies on findings-report and checks the audience it is given.
import * as declarationRoute from "@/app/api/declaration/route";
import * as letterRoute from "@/app/api/letters/[letterType]/route";

jest.mock("@/contracts/server/routes/boundary", () =>
  jest.requireActual<typeof import("./boundaryCapture")>("./boundaryCapture").mockModule(),
);

import { fail } from "@/contracts/server/errors/result";
import { GeneratedLetter, LETTER_TYPES } from "@/contracts/server/schemas/reportContent";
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

const get = (cookie: string | undefined, letterType: string = "billing-query-list") =>
  call(letterRoute.GET, "GET", `/letters/${letterType}`, { cookie, params: { letterType } });

const LETTER = {
  letterType: "billing-query-list",
  title: "Questions about my bill",
  body: "Synthetic letter body.",
  disclaimer: "Synthetic disclaimer.",
  text: "Questions about my bill\n\nSynthetic letter body.\n\nSynthetic disclaimer.",
  contentVersion: "text-test",
} as const;

describe("GET /api/letters/{letterType}", () => {
  it("answers 200 with the generated letter, for a living patient", async () => {
    const cookie = await processedSession();
    const generate = jest
      .spyOn(getContainer().findingsReport, "generateLetter")
      .mockResolvedValue({ ok: true, value: LETTER });
    const body = await expectJson(await get(cookie));
    expect(GeneratedLetter.parse(body)).toEqual(LETTER);
    expect(generate).toHaveBeenCalledWith({
      sessionId: cookie,
      letterType: "billing-query-list",
      audience: { patientDeceased: false },
    });
  });

  it("gives findings-report patientDeceased true after a passed-away declaration", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const declared = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: {
        relationship: "spouse",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-has-passed-away",
      },
    });
    expect(declared.status).toBe(204);
    const generate = jest
      .spyOn(getContainer().findingsReport, "generateLetter")
      .mockResolvedValue({ ok: true, value: LETTER });
    await expectJson(await get(cookie));
    expect(generate.mock.calls[0]![0].audience).toEqual({ patientDeceased: true });
  });

  it.each(LETTER_TYPES.map((t) => [t]))(
    "answers 422 for %s when no letter is offered for the findings",
    async (letterType) => {
      const cookie = await processedSession();
      await expectError(await get(cookie, letterType), 422, "VALIDATION_FAILED");
    },
  );

  it("answers 422 for a letter type that does not exist (strict params)", async () => {
    const cookie = await processedSession();
    const generate = jest.spyOn(getContainer().findingsReport, "generateLetter");
    await expectError(await get(cookie, "complaint-to-court"), 422, "VALIDATION_FAILED");
    expect(generate).not.toHaveBeenCalled();
  });

  it("answers 404 before any report and 409 JOB_RUNNING while the job prepares it", async () => {
    const cookie = await openSession();
    await expectError(await get(cookie), 404, "NOT_FOUND");
    preparing();
    await expectError(await get(cookie), 409, "JOB_RUNNING");
  });

  it("answers 401 and 403 GATE_NOT_PASSED", async () => {
    await expectError(await get(undefined), 401, "SESSION_INVALID");
    const fresh = await startSession();
    await expectError(await get(fresh), 403, "GATE_NOT_PASSED");
  });

  it("answers 503 from a failing findings-report without its reason", async () => {
    const cookie = await processedSession();
    jest
      .spyOn(getContainer().findingsReport, "generateLetter")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", UNIT_REASON));
    await expectError(await get(cookie), 503, "STORE_UNAVAILABLE", [UNIT_REASON]);
  });

  it("is built with every gate, no Origin check and no rateLimit hook (NFR7.6)", () => {
    expectThinRoute(letterRoute.GET, false);
    expect(routeOf("/letters/{letterType}", "GET").doc.errors).not.toContain("RATE_LIMITED");
  });
});
