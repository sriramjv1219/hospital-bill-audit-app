// Step 5: the route boundary's order and its session-privacy additions (security-design section
// 5, R-04; CN-SP2, CN-SP6, CN-SP15). Synthetic routes over the stand-in container; no real data.
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { ResolvedSession } from "@/contracts/types/interfaces/units";
import { resetAfterResponseMode } from "@/contracts/server/config/afterResponseMode";
import { Deadline } from "@/contracts/server/deadline";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import {
  boundary,
  replyEmpty,
  replyJson,
  routeInput,
  type BoundarySpec,
  type GateLevel,
  type Reply,
  type RouteCall,
  type RouteOutcome,
  type SessionMode,
} from "@/contracts/server/routes/boundary";
import { getContainer } from "@/contracts/standins/container";
import { apiEnv, call, FOREIGN, jsonOf, type ApiEnv } from "../../contracts/api/helpers";
import { openSession, startSession } from "../../contracts/api/journey";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

let env: ApiEnv;
let logs: CapturedLogs;

beforeEach(async () => {
  env = await apiEnv();
  logs = captureLogs();
  process.env.SESSION_PRIVACY_AFTER_RESPONSE = "unavailable";
  resetAfterResponseMode();
});

afterEach(async () => {
  jest.restoreAllMocks();
  logs.stop();
  delete process.env.SESSION_PRIVACY_AFTER_RESPONSE;
  resetAfterResponseMode();
  await env.cleanup();
});

const Body = z.strictObject({ n: z.int() });

type Spec = Partial<BoundarySpec<ReturnType<typeof routeInput>, SessionMode>>;

type Unit = (args: RouteCall<unknown, "required">) => Promise<Result<Reply>>;

/** A state-changing JSON route; `spec` overrides any field. */
function route(spec: Spec = {}, unit: Unit = async () => ok(replyJson(200, { done: true }))) {
  return boundary(
    {
      changesState: true,
      session: "required",
      body: "json",
      input: routeInput({ body: Body }),
      ...spec,
    } as BoundarySpec<ReturnType<typeof routeInput>, "required">,
    unit,
  );
}

const never = <T>() => new Promise<T>(() => undefined);

function resolvedAs(patch: Partial<ResolvedSession["gates"]>, answersLocked = false) {
  const sp = getContainer().sessionPrivacy;
  const real = sp.resolveSession.bind(sp);
  jest.spyOn(sp, "resolveSession").mockImplementation(async (input, deadline) => {
    const resolved = await real(input, deadline);
    if (!resolved.ok) return resolved;
    return ok({
      ...resolved.value,
      gates: { ...resolved.value.gates, ...patch },
      answersLocked,
    });
  });
}

describe("the boundary order (security-design section 5)", () => {
  it("sets no-store on a success and on a failure", async () => {
    const cookie = await openSession();
    const good = await call(route(), "POST", "/x", { cookie, json: { n: 1 } });
    const bad = await call(route(), "POST", "/x", { cookie, json: { n: "x" } });
    expect([good.status, bad.status]).toEqual([200, 422]);
    expect(good.headers.get("cache-control")).toBe("no-store");
    expect(bad.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a foreign Origin with 403 before anything else", async () => {
    const resolve = jest.spyOn(getContainer().sessionPrivacy, "resolveSession");
    const response = await call(route(), "POST", "/x", { origin: FOREIGN, json: { n: 1 } });
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("ORIGIN_REJECTED");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("answers a malformed and an unknown session ID with the same 401", async () => {
    const malformed = await call(route(), "POST", "/x", { cookie: "nope", json: { n: 1 } });
    const unknown = await call(route(), "POST", "/x", {
      cookie: `ses_${"A".repeat(22)}`,
      json: { n: 1 },
    });
    expect([malformed.status, unknown.status]).toEqual([401, 401]);
    expect(await jsonOf(malformed)).toEqual(await jsonOf(unknown));
  });

  it.each([
    ["consent", {}, false, "before consent", 403],
    ["all", { betaAnswered: false }, false, "with the beta unanswered", 403],
    ["all", {}, false, "with every gate passed", 200],
    ["upload", {}, false, "with the answers not locked", 403],
    ["upload", {}, true, "with the answers locked", 200],
  ] as const)("gate %s %s %s answers %i", async (gates, patch, locked, _label, status) => {
    const cookie = gates === "consent" ? await startSession() : await openSession();
    resolvedAs(patch, locked);
    const response = await call(route({ gates: gates as GateLevel }), "POST", "/x", {
      cookie,
      json: { n: 1 },
    });
    expect(response.status).toBe(status);
    if (status === 403) expect((await jsonOf(response)).code).toBe("GATE_NOT_PASSED");
  });

  it("opens the upload gate once lockAnswers has run on the stand-in", async () => {
    const cookie = await openSession();
    const upload = route({ gates: "upload" });
    expect((await call(upload, "POST", "/x", { cookie, json: { n: 1 } })).status).toBe(403);
    expect(await getContainer().sessionPrivacy.lockAnswers(cookie as never)).toEqual(okVoid());
    expect((await call(upload, "POST", "/x", { cookie, json: { n: 1 } })).status).toBe(200);
  });

  it("counts a call with a bad body in the rate hook, then answers 422", async () => {
    const cookie = await openSession();
    const rateLimit = jest.fn(async () => okVoid());
    const response = await call(route({ rateLimit }), "POST", "/x", {
      cookie,
      json: { n: "bad" },
    });
    expect(rateLimit).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(422);
  });

  it("reads 4 KB bodies: 4,096 bytes are read and one byte more is refused", async () => {
    const cookie = await openSession();
    const LooseBody = z.strictObject({ pad: z.string() });
    const fourKb = boundary(
      {
        changesState: true,
        session: "required",
        body: "json",
        maxBodyBytes: 4096,
        input: routeInput({ body: LooseBody }),
      },
      async () => ok(replyEmpty(204)),
    );
    const sized = (bytes: number) => ({ pad: "x".repeat(bytes - '{"pad":""}'.length) });
    expect((await call(fourKb, "POST", "/x", { cookie, json: sized(4096) })).status).toBe(204);
    expect((await call(fourKb, "POST", "/x", { cookie, json: sized(4097) })).status).toBe(422);
  });

  it("answers a strict parse failure with 422 and never runs the call", async () => {
    const cookie = await openSession();
    const unit = jest.fn(async () => ok(replyEmpty(204)));
    const response = await call(route({}, unit), "POST", "/x", {
      cookie,
      json: { n: 1, extra: true },
    });
    expect(response.status).toBe(422);
    expect(unit).not.toHaveBeenCalled();
  });

  it("writes activity before the call, and none on activity: false", async () => {
    const cookie = await openSession();
    const order: string[] = [];
    const sp = getContainer().sessionPrivacy;
    jest.spyOn(sp, "touchActivity").mockImplementation(async () => {
      order.push("activity");
      return okVoid();
    });
    const unit = async () => {
      order.push("call");
      return ok(replyEmpty(204));
    };
    await call(route({}, unit), "POST", "/x", { cookie, json: { n: 1 } });
    expect(order).toEqual(["activity", "call"]);
    order.length = 0;
    await call(route({ activity: false }, unit), "POST", "/x", { cookie, json: { n: 1 } });
    expect(order).toEqual(["call"]);
  });

  it("passes resolvePurpose to resolveSession (CN-SP15)", async () => {
    const cookie = await openSession();
    const resolve = jest.spyOn(getContainer().sessionPrivacy, "resolveSession");
    await call(route({ resolvePurpose: "discard" }), "POST", "/x", { cookie, json: { n: 1 } });
    expect(resolve).toHaveBeenCalledWith({ cookieValue: cookie, purpose: "discard" }, undefined);
  });
});

describe("onOutcome (security-design section 5, R-04)", () => {
  type Path = readonly [string, () => Promise<Response>, RouteOutcome];

  async function paths(onOutcome: NonNullable<Spec["onOutcome"]>): Promise<Path[]> {
    const cookie = await openSession();
    const fresh = await startSession();
    const with_ = (spec: Spec, unit?: Parameters<typeof route>[1]) =>
      route({ onOutcome, ...spec }, unit);
    return [
      ["success", () => call(with_({}), "POST", "/x", { cookie, json: { n: 1 } }), { ok: true }],
      [
        "Origin",
        () => call(with_({}), "POST", "/x", { origin: FOREIGN, json: { n: 1 } }),
        { code: "ORIGIN_REJECTED" },
      ],
      [
        "missing cookie",
        () => call(with_({}), "POST", "/x", { json: { n: 1 } }),
        { code: "SESSION_INVALID" },
      ],
      [
        "resolve",
        () => call(with_({}), "POST", "/x", { cookie: "ses_x", json: { n: 1 } }),
        { code: "SESSION_INVALID" },
      ],
      [
        "gate",
        () => call(with_({ gates: "all" }), "POST", "/x", { cookie: fresh, json: { n: 1 } }),
        { code: "GATE_NOT_PASSED" },
      ],
      [
        "rate limit",
        () =>
          call(with_({ rateLimit: async () => fail("RATE_LIMITED", "synthetic") }), "POST", "/x", {
            cookie,
            json: { n: 1 },
          }),
        { code: "RATE_LIMITED" },
      ],
      [
        "body",
        () =>
          call(with_({ maxBodyBytes: 8 }), "POST", "/x", {
            cookie,
            json: { n: 123456789 },
          }),
        { code: "VALIDATION_FAILED" },
      ],
      [
        "parse",
        () => call(with_({}), "POST", "/x", { cookie, json: { n: "x" } }),
        { code: "VALIDATION_FAILED" },
      ],
      [
        "call failure",
        () =>
          call(
            with_({}, async () => fail("STORE_UNAVAILABLE", "synthetic")),
            "POST",
            "/x",
            { cookie, json: { n: 1 } },
          ),
        { code: "STORE_UNAVAILABLE" },
      ],
      [
        "fault",
        () =>
          call(
            with_({}, async () => {
              throw new Error("synthetic fault");
            }),
            "POST",
            "/x",
            { cookie, json: { n: 1 } },
          ),
        { code: "INTERNAL" },
      ],
    ];
  }

  it("is called exactly once with the outcome on every return path", async () => {
    const seen: RouteOutcome[] = [];
    const hook = jest.fn(async (outcome: RouteOutcome) => void seen.push(outcome));
    for (const [name, run, expected] of await paths(hook)) {
      seen.length = 0;
      await run();
      expect([name, seen]).toEqual([name, [expected]]);
    }
    expect(hook).toHaveBeenCalledTimes(10);
  });

  it("never changes the answer when it throws, rejects or fails", async () => {
    const cookie = await openSession();
    const hooks: NonNullable<Spec["onOutcome"]>[] = [
      async () => {
        throw new Error("synthetic hook fault");
      },
      () => Promise.reject(new Error("synthetic rejection")),
      async (): Promise<Result<void>> => fail("STORE_UNAVAILABLE", "synthetic"),
    ];
    for (const onOutcome of hooks) {
      const response = await call(route({ onOutcome }), "POST", "/x", { cookie, json: { n: 1 } });
      expect(response.status).toBe(200);
      expect(await jsonOf(response)).toEqual({ done: true });
    }
    const events = logs.lines().map((l) => `${String(l.event)}:${String(l.step)}`);
    expect(events.filter((e) => e === "unit.fault:after-response")).toHaveLength(2);
    expect(events.filter((e) => e === "unit.failure:after-response")).toHaveLength(1);
  });
});

describe("deadlineMs (security-design section 5; reliability-design section 2)", () => {
  it("answers 503 by the deadline when resolveSession stalls", async () => {
    const cookie = await openSession();
    jest.spyOn(getContainer().sessionPrivacy, "resolveSession").mockImplementation(never);
    const started = Date.now();
    const response = await call(route({ deadlineMs: 60 }), "POST", "/x", {
      cookie,
      json: { n: 1 },
    });
    expect(response.status).toBe(503);
    expect((await jsonOf(response)).code).toBe("STORE_UNAVAILABLE");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("answers 503 by the deadline when the rate hook stalls, and the call never runs", async () => {
    const cookie = await openSession();
    const unit = jest.fn(async () => ok(replyEmpty(204)));
    const response = await call(route({ deadlineMs: 60, rateLimit: never }, unit), "POST", "/x", {
      cookie,
      json: { n: 1 },
    });
    expect(response.status).toBe(503);
    expect(unit).not.toHaveBeenCalled();
  });

  it("passes the same deadline to resolveSession, the rate hook, touchActivity and the call", async () => {
    const cookie = await openSession();
    const sp = getContainer().sessionPrivacy;
    const resolve = jest.spyOn(sp, "resolveSession");
    const touch = jest.spyOn(sp, "touchActivity");
    const rateLimit = jest.fn(async () => okVoid());
    let seen: Deadline | undefined;
    await call(
      route({ deadlineMs: 5_000, rateLimit }, async ({ deadline }) => {
        seen = deadline;
        return ok(replyEmpty(204));
      }),
      "POST",
      "/x",
      { cookie, json: { n: 1 } },
    );
    expect(seen).toBeInstanceOf(Deadline);
    expect(resolve.mock.calls[0]?.[1]).toBe(seen);
    expect(rateLimit.mock.calls[0]).toEqual([cookie, getContainer(), seen]);
    expect(touch.mock.calls[0]?.[1]).toBe(seen);
  });

  it("gives the call no deadline when the route names none", async () => {
    const cookie = await openSession();
    let seen: Deadline | undefined | "unset" = "unset";
    await call(
      route({}, async ({ deadline }) => {
        seen = deadline;
        return ok(replyEmpty(204));
      }),
      "POST",
      "/x",
      { cookie, json: { n: 1 } },
    );
    expect(seen).toBeUndefined();
  });

  it("caps the outcome hook by the deadline's time left before the answer", async () => {
    const cookie = await openSession();
    const started = Date.now();
    const response = await call(
      route({ deadlineMs: 80, outcomeCapMs: 5_000, onOutcome: never }),
      "POST",
      "/x",
      { cookie, json: { n: 1 } },
    );
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(logs.lines()).toContainEqual(
      expect.objectContaining({ event: "unit.failure", code: "TIMED_OUT", step: "after-response" }),
    );
  });
});
