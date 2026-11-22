// The shared REST boundary wrapper (security-design.md section 2; BR1.3, BR1.5 to BR1.7,
// NFR7.5, NFR7.8). Synthetic routes isolate each of the six steps.
import { z } from "zod";
import type { ErrorCode } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  boundary,
  isBoundaryHandler,
  replyEmpty,
  replyJson,
  routeInput,
  type GateLevel,
} from "@/contracts/server/routes/boundary";
import { mapFailure } from "@/contracts/server/routes/errorResponse";
import { getContainer, resetContainer } from "@/contracts/standins/container";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import { apiEnv, call, FOREIGN, jsonOf, type ApiEnv } from "./helpers";
import { giveConsent, openSession, startSession } from "./journey";

const SECRET_REASON = "probe-reason Synthetic Patient Name 98765 paise";

let env: ApiEnv;
let logs: CapturedLogs;

beforeEach(async () => {
  env = await apiEnv();
  logs = captureLogs();
});

afterEach(async () => {
  logs.stop();
  await env.cleanup();
});

function routeReturning(code: ErrorCode | string, limit?: number, gates: GateLevel = "none") {
  return boundary(
    { changesState: true, session: "required", gates, input: routeInput() },
    async () => fail(code as ErrorCode, SECRET_REASON, limit),
  );
}

const stateRoute = (gates: GateLevel = "none") =>
  boundary(
    {
      changesState: true,
      session: "required",
      gates,
      body: "json",
      input: routeInput({ body: z.strictObject({ n: z.int() }) }),
    },
    async ({ input }) => ok(replyJson(200, { n: input.body.n })),
  );

describe("step order", () => {
  it("checks Origin before the session: a foreign origin with no cookie is ORIGIN_REJECTED", async () => {
    const response = await call(stateRoute(), "POST", "/x", { origin: FOREIGN, json: { n: 1 } });
    expect(response.status).toBe(403);
    expect(await jsonOf(response)).toMatchObject({ code: "ORIGIN_REJECTED" });
  });

  it("checks the session before the input: no cookie with a bad body is SESSION_INVALID", async () => {
    const response = await call(stateRoute(), "POST", "/x", { json: { n: "bad" } });
    expect(response.status).toBe(401);
    expect(await jsonOf(response)).toMatchObject({ code: "SESSION_INVALID" });
  });

  it("checks the gates before the input: a bad body before consent is GATE_NOT_PASSED", async () => {
    const cookie = await startSession();
    const response = await call(stateRoute("consent"), "POST", "/x", { cookie, json: { n: "x" } });
    expect(response.status).toBe(403);
    expect(await jsonOf(response)).toMatchObject({ code: "GATE_NOT_PASSED" });
  });

  it("parses the input before the call: a bad body is VALIDATION_FAILED and the call never runs", async () => {
    const cookie = await openSession();
    const unit = jest.fn(async () => ok(replyEmpty(204)));
    const route = boundary(
      {
        changesState: true,
        session: "required",
        body: "json",
        input: routeInput({ body: z.strictObject({ n: z.int() }) }),
      },
      unit,
    );
    const response = await call(route, "POST", "/x", { cookie, json: { n: 1, extra: true } });
    expect(response.status).toBe(422);
    expect(await jsonOf(response)).toEqual({
      code: "VALIDATION_FAILED",
      message: expect.any(String),
    });
    expect(unit).not.toHaveBeenCalled();
  });

  it("passes the gates once consent is recorded and answers the call's reply", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const response = await call(stateRoute("consent"), "POST", "/x", { cookie, json: { n: 7 } });
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({ n: 7 });
  });
});

describe("Origin check (D-CD8, NFR7.8)", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "refuses a foreign and a missing Origin on %s",
    async (method) => {
      const cookie = await openSession();
      const route = boundary(
        { changesState: true, session: "required", input: routeInput() },
        async () => ok(replyEmpty(204)),
      );
      for (const origin of [FOREIGN, null, "null", "http://localhost:3100.attacker.example"]) {
        const response = await call(route, method, "/x", { cookie, origin });
        expect(response.status).toBe(403);
        expect((await jsonOf(response)).code).toBe("ORIGIN_REJECTED");
      }
    },
  );

  it.each(["GET", "HEAD"])("does not check Origin on %s", async (method) => {
    const cookie = await openSession();
    const route = boundary(
      { changesState: false, session: "required", input: routeInput() },
      async () => ok(replyEmpty(200)),
    );
    const response = await call(route, method, "/x", { cookie, origin: FOREIGN });
    expect(response.status).toBe(200);
  });
});

describe("no-store (FR2.10, NFR7.8)", () => {
  it("sets Cache-Control: no-store on successes and on every failure class", async () => {
    const cookie = await openSession();
    const responses = [
      await call(stateRoute(), "POST", "/x", { cookie, json: { n: 1 } }),
      await call(stateRoute(), "POST", "/x", { origin: FOREIGN, json: { n: 1 } }),
      await call(stateRoute(), "POST", "/x", { json: { n: 1 } }),
      await call(stateRoute(), "POST", "/x", { cookie, json: { n: "x" } }),
      await call(routeReturning("NOT_FOUND"), "POST", "/x", { cookie }),
    ];
    for (const response of responses) {
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("error bodies (NFR7.5, BR1.6)", () => {
  it.each<[ErrorCode, number]>([
    ["NOT_FOUND", 404],
    ["JOB_RUNNING", 409],
    ["CHECKSUM_MISMATCH", 422],
    ["STORE_UNAVAILABLE", 503],
    ["NOT_IMPLEMENTED", 500],
    ["DECLARATION_INCOMPLETE", 422],
  ])("%s gives status %i with exactly code and message, never the reason", async (code, status) => {
    const cookie = await openSession();
    const response = await call(routeReturning(code, 5), "POST", "/x", { cookie });
    const text = await response.text();
    expect(response.status).toBe(status);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["code", "message"]);
    expect(text).not.toContain("probe-reason");
    expect(text).not.toMatch(/at .*\.ts|node_modules|Error:/);
  });

  it("adds limit only for LIMIT_* codes", async () => {
    const cookie = await openSession();
    const response = await call(routeReturning("LIMIT_FILES", 20), "POST", "/x", { cookie });
    expect(response.status).toBe(409);
    expect(await jsonOf(response)).toEqual({
      code: "LIMIT_FILES",
      message: expect.any(String),
      limit: 20,
    });
  });

  it("maps a declaration gap to the browser code VALIDATION_FAILED with its own catalogue text", () => {
    const mapped = mapFailure({ code: "DECLARATION_INCOMPLETE", reason: "x" });
    expect(mapped.body.code).toBe("VALIDATION_FAILED");
    expect(mapped.body.message).toMatch(/declarations/);
  });

  it("gives LIMIT_PAGES 409 at announce and 422 at completion", () => {
    const info = { code: "LIMIT_PAGES" as const, reason: "x", limit: 60 };
    expect(mapFailure(info, "announce").status).toBe(409);
    expect(mapFailure(info, "complete").status).toBe(422);
  });
});

describe("faults and unknown codes (BR1.3, BR1.5, BR1.7)", () => {
  it("turns a thrown handler into 500 INTERNAL and logs a stack without the message", async () => {
    const cookie = await openSession();
    const route = boundary(
      { changesState: true, session: "required", input: routeInput() },
      async () => {
        throw new Error(SECRET_REASON);
      },
    );
    const response = await call(route, "POST", "/x", { cookie });
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(text).code).toBe("INTERNAL");
    expect(text).not.toContain("probe-reason");
    expect(logs.raw()).not.toContain("probe-reason");
    expect(logs.lines().some((line) => line.event === "route.fault")).toBe(true);
  });

  it("treats a code the registry does not know as INTERNAL", async () => {
    const cookie = await openSession();
    const response = await call(routeReturning("SOMETHING_NEW"), "POST", "/x", { cookie });
    expect(response.status).toBe(500);
    expect((await jsonOf(response)).code).toBe("INTERNAL");
  });

  it("follows the handling entry for CANCELLED: the caller gets SESSION_INVALID", async () => {
    const cookie = await openSession();
    const response = await call(routeReturning("CANCELLED"), "POST", "/x", { cookie });
    expect(response.status).toBe(401);
    expect((await jsonOf(response)).code).toBe("SESSION_INVALID");
  });

  it.each<ErrorCode>([
    "READ_FAILED",
    "READ_TIMEOUT",
    "READ_REJECTED",
    "SERVICE_UNAVAILABLE",
    "STORE_FAILED",
  ])("never sends %s to a browser: answers INTERNAL and logs the unhandled code", async (code) => {
    const cookie = await openSession();
    const response = await call(routeReturning(code), "POST", "/x", { cookie });
    const body = await jsonOf(response);
    expect(response.status).toBe(500);
    expect(body.code).toBe("INTERNAL");
    expect(JSON.stringify(body)).not.toContain(code);
    expect(logs.lines()).toEqual(
      expect.arrayContaining([expect.objectContaining({ event: "route.unhandled-code", code })]),
    );
  });

  it("answers 500 INTERNAL when the container refuses to start (launch profile)", async () => {
    process.env.APP_BUILD_PROFILE = "launch";
    resetContainer();
    const route = boundary(
      { changesState: false, session: "none", input: routeInput() },
      async () => ok(replyEmpty(200)),
    );
    const response = await call(route, "GET", "/x");
    expect(response.status).toBe(500);
    expect((await jsonOf(response)).code).toBe("INTERNAL");
    delete process.env.APP_BUILD_PROFILE;
  });
});

describe("session resolution and activity", () => {
  it("refuses an ended session's cookie and a malformed cookie with SESSION_INVALID", async () => {
    const cookie = await openSession();
    const c = getContainer();
    await c.sessionPrivacy.discardEverything(cookie as never);
    const route = stateRoute();
    for (const value of [cookie, "not-a-session", `ses_${"A".repeat(22)}`]) {
      const response = await call(route, "POST", "/x", { cookie: value, json: { n: 1 } });
      expect(response.status).toBe(401);
    }
  });

  it("counts a state-changing call as activity and a read as not", async () => {
    const cookie = await openSession();
    const touch = jest.spyOn(getContainer().sessionPrivacy, "touchActivity");
    await call(stateRoute(), "POST", "/x", { cookie, json: { n: 1 } });
    expect(touch).toHaveBeenCalledTimes(1);
    const read = boundary(
      { changesState: false, session: "required", input: routeInput() },
      async () => ok(replyEmpty(200)),
    );
    await call(read, "GET", "/x", { cookie });
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it("refuses unknown query parameters (strict input)", async () => {
    const cookie = await openSession();
    const route = boundary(
      { changesState: false, session: "required", input: routeInput() },
      async () => ok(replyEmpty(200)),
    );
    const response = await call(route, "GET", "/x", { cookie, query: "?sessionId=abc" });
    expect(response.status).toBe(422);
  });
});

describe("logging and marker", () => {
  it("logs failures with a per-request correlation ID and never the session ID", async () => {
    const cookie = await openSession();
    await call(routeReturning("NOT_FOUND"), "POST", "/x", { cookie });
    await call(routeReturning("NOT_FOUND"), "POST", "/x", { cookie });
    const ids = logs
      .lines()
      .filter((line) => line.event === "route.failure")
      .map((line) => line.correlationId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^req_[A-Za-z0-9_-]{22}$/);
    expect(ids[0]).not.toBe(ids[1]);
    expect(logs.raw()).not.toContain(cookie);
    expect(logs.raw()).not.toContain("probe-reason");
  });

  it("marks what it produces, and nothing else", () => {
    const route = boundary(
      { changesState: false, session: "none", input: routeInput() },
      async () => ok(replyEmpty(200)),
    );
    expect(isBoundaryHandler(route)).toBe(true);
    expect(isBoundaryHandler(async () => new Response())).toBe(false);
    expect(isBoundaryHandler(undefined)).toBe(false);
  });
});
