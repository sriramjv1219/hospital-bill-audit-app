// Route tests for document-intake Group 4 (code-generation Step 61; C1; D-CD8; BR8.5; R-06): the
// beta reference-code routes with their Origin check and `no-store`, and the probe route, which
// answers NOT_FOUND without its token, with a wrong one, or with none configured, and otherwise
// starts a marked synthetic session. Through the contracts container with the unit wired and a
// scripted fake renderer. Every byte and token is made up; tokens are generated in the test.
import * as codesRoute from "@/app/api/beta/reference-codes/route";
import * as shownRoute from "@/app/api/beta/reference-codes/shown/route";
import * as checklistRoute from "@/app/api/checklist/route";
import * as probeRoute from "@/app/api/probe/session/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import { processSingleton } from "@/contracts/server/config/processSingleton";
import { readRuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { PROBE_TOKEN_HEADER } from "@/contracts/server/routes/probe";
import { BetaReferenceCodes } from "@/contracts/server/schemas/operations";
import { createContainer, getContainer } from "@/contracts/standins/container";
import {
  apiEnv,
  call,
  cookieFrom,
  FOREIGN,
  jsonOf,
  type ApiEnv,
} from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { FakeTransport } from "../render/fakeRenderer";
import { okRun } from "../uploads/harness";
import { newId } from "@/contracts/server/ids/newId";

/** A token made in the test from two contracts IDs' random parts: 44 URL-safe characters. */
const newToken = () => `${newId("JobId").slice(4)}${newId("JobId").slice(4)}`;

let env: ApiEnv;
let logs: CapturedLogs;
let token: string;

function wire(probeToken: string | undefined) {
  const config = readRuntimeConfig(process.env);
  if (!config.ok) throw new Error(config.error.reason);
  const transport = new FakeTransport((run, request) => okRun(1)(run, request));
  processSingleton("stand-in-container", () =>
    createContainer(config.value, {
      intake: { transport },
      ...(probeToken !== undefined ? { intakeProbeToken: probeToken } : {}),
    }),
  );
}

beforeEach(async () => {
  env = await apiEnv();
  token = newToken();
  wire(token);
  logs = captureLogs();
});
afterEach(async () => {
  logs.stop();
  await env.cleanup();
});

const codes = (cookie?: string) =>
  call(codesRoute.GET, "GET", "/beta/reference-codes", { ...(cookie ? { cookie } : {}) });
const shown = (cookie: string | undefined, json: unknown, origin?: string | null) =>
  call(shownRoute.POST, "POST", "/beta/reference-codes/shown", {
    ...(cookie ? { cookie } : {}),
    json,
    ...(origin !== undefined ? { origin } : {}),
  });
const probe = (headers: Record<string, string> = {}, origin?: string | null) =>
  call(probeRoute.POST, "POST", "/probe/session", {
    headers,
    ...(origin !== undefined ? { origin } : {}),
  });

describe("GET /beta/reference-codes", () => {
  it("answers no codes outside the beta, with no-store", async () => {
    const cookie = await openSession();
    const response = await codes(cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await jsonOf(response);
    expect(BetaReferenceCodes.safeParse(body).success).toBe(true);
    expect(body).toEqual({ referenceCodes: [] });
  });

  it("answers 401 with no session", async () => {
    const response = await codes();
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("POST /beta/reference-codes/shown", () => {
  it("answers 204 for codes the session does not hold", async () => {
    const cookie = await openSession();
    const response = await shown(cookie, { referenceCodes: ["SYN0000001"] });
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["a foreign", FOREIGN],
    ["no", null],
  ])("refuses %s Origin with 403", async (_name, origin) => {
    const cookie = await openSession();
    const response = await shown(cookie, { referenceCodes: ["SYN0000001"] }, origin);
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a malformed code, an empty list and an unknown field with 422 VALIDATION_FAILED", async () => {
    const cookie = await openSession();
    for (const json of [
      { referenceCodes: ["short"] },
      { referenceCodes: [] },
      { referenceCodes: ["SYN0000001"], sessionId: "ses_x" },
    ]) {
      const response = await shown(cookie, json);
      expect(response.status).toBe(422);
      expect((await jsonOf(response)).code).toBe("VALIDATION_FAILED");
    }
  });
});

describe("POST /probe/session (R-06)", () => {
  it("answers 404 without the token, as if the route did not exist", async () => {
    const response = await probe();
    expect(response.status).toBe(404);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 404 with a wrong token, and never logs either token", async () => {
    const wrong = newToken();
    const response = await probe({ [PROBE_TOKEN_HEADER]: wrong });
    expect(response.status).toBe(404);
    expect(logs.raw()).not.toContain(wrong);
    expect(logs.raw()).not.toContain(token);
  });

  it("answers 404 with any token when none is configured", async () => {
    await env.cleanup();
    env = await apiEnv();
    wire(undefined);
    const response = await probe({ [PROBE_TOKEN_HEADER]: token });
    expect(response.status).toBe(404);
  });

  it("refuses a foreign Origin with 403 before reading the token", async () => {
    const response = await probe({ [PROBE_TOKEN_HEADER]: token }, FOREIGN);
    expect(response.status).toBe(403);
  });

  it("starts a session past both gates with its bill stage, marked as a probe", async () => {
    const response = await probe({ [PROBE_TOKEN_HEADER]: token });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const cookie = cookieFrom(response);
    expect(cookie).toBeDefined();
    const checklist = await call(checklistRoute.GET, "GET", "/checklist", { cookie });
    expect(checklist.status).toBe(200);
    expect((await jsonOf(checklist)).billStage).toBe("at-discharge");
    const listed = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    expect(listed.status).toBe(200);
    const line = logs
      .lines()
      .filter((l) => l.event === "document-intake.call" && l.intakeOperation === "listFiles")
      .at(-1);
    expect(line).toMatchObject({ intakeProbe: "yes" });
  });

  it("leaves a family's session unmarked", async () => {
    const cookie = await openSession();
    await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    const line = logs
      .lines()
      .filter((l) => l.event === "document-intake.call" && l.intakeOperation === "listFiles")
      .at(-1);
    expect(line).toMatchObject({ intakeProbe: "no" });
    expect(getContainer().intakeProbeToken).toBe(token);
  });
});
