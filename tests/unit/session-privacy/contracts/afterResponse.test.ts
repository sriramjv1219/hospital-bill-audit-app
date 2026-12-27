// Step 5: the R-02 guard on work after the answer (Infrastructure Design R-02, Q1 A).
import { z } from "zod";
import {
  AFTER_RESPONSE_ENV,
  afterResponseMode,
  readAfterResponseMode,
  resetAfterResponseMode,
} from "@/contracts/server/config/afterResponseMode";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import {
  afterOrDetach,
  afterOrInline,
  afterResponse,
  type Schedule,
} from "@/contracts/server/routes/afterResponse";
import { boundary, replyEmpty, routeInput } from "@/contracts/server/routes/boundary";
import { apiEnv, call, type ApiEnv } from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
  resetAfterResponseMode();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
  delete process.env[AFTER_RESPONSE_ENV];
  resetAfterResponseMode();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("the R-02 setting", () => {
  it("is available when unset, takes the two values and refuses anything else", () => {
    expect(readAfterResponseMode({})).toEqual(ok("available"));
    expect(readAfterResponseMode({ [AFTER_RESPONSE_ENV]: "" })).toEqual(ok("available"));
    expect(readAfterResponseMode({ [AFTER_RESPONSE_ENV]: "unavailable" })).toEqual(
      ok("unavailable"),
    );
    const bad = readAfterResponseMode({ [AFTER_RESPONSE_ENV]: "maybe" });
    expect(bad.ok ? "OK" : bad.error.code).toBe("VALIDATION_FAILED");
  });

  it("is read once per process, and a bad value throws instead of guessing", () => {
    process.env[AFTER_RESPONSE_ENV] = "unavailable";
    expect(afterResponseMode()).toBe("unavailable");
    process.env[AFTER_RESPONSE_ENV] = "available";
    expect(afterResponseMode()).toBe("unavailable");
    resetAfterResponseMode();
    process.env[AFTER_RESPONSE_ENV] = "Unavailable";
    expect(() => afterResponseMode()).toThrow(AFTER_RESPONSE_ENV);
  });
});

describe("afterResponse, afterOrInline and afterOrDetach", () => {
  it("calls after() in available mode", async () => {
    const schedule = jest.fn<void, Parameters<Schedule>>();
    const task = jest.fn();
    afterResponse(task, schedule, "available");
    await afterOrInline(task, { capMs: 200, mode: "available", schedule });
    afterOrDetach(task, { mode: "available", schedule });
    expect(schedule).toHaveBeenCalledTimes(3);
    expect(task).not.toHaveBeenCalled();
  });

  it("never calls after() in unavailable mode, and every task still runs", async () => {
    const schedule = jest.fn<void, Parameters<Schedule>>();
    const task = jest.fn(async () => undefined);
    afterResponse(task, schedule, "unavailable");
    await afterOrInline(task, { capMs: 200, mode: "unavailable", schedule });
    afterOrDetach(task, { mode: "unavailable", schedule });
    await flush();
    expect(schedule).not.toHaveBeenCalled();
    expect(task).toHaveBeenCalledTimes(3);
  });

  it("runs the task at once when after() is called outside a request scope", () => {
    const task = jest.fn();
    const outside: Schedule = () => {
      throw new Error("`after` was called outside a request scope.");
    };
    afterResponse(task, outside, "available");
    expect(task).toHaveBeenCalledTimes(1);
    const other: Schedule = () => {
      throw new Error("`after()` will not work correctly, because `waitUntil` is not available");
    };
    expect(() => afterResponse(task, other, "available")).toThrow("waitUntil");
  });

  it("afterOrInline drops a stalled task at its cap and logs unit.failure", async () => {
    jest.useFakeTimers();
    let done = false;
    const waiting = afterOrInline(() => new Promise<void>(() => undefined), {
      capMs: 200,
      mode: "unavailable",
    }).then(() => {
      done = true;
    });
    await jest.advanceTimersByTimeAsync(199);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
    expect(logs.lines()).toContainEqual(
      expect.objectContaining({ event: "unit.failure", code: "TIMED_OUT", step: "after-response" }),
    );
  });

  it("afterOrDetach does not wait for its task, and logs the task's failure", async () => {
    let finish: () => void = () => undefined;
    const task = () =>
      new Promise<ReturnType<typeof fail>>((resolve) => {
        finish = () => resolve(fail("STORE_UNAVAILABLE", "synthetic"));
      });
    afterOrDetach(task, { mode: "unavailable" });
    expect(logs.lines()).toEqual([]);
    finish();
    await flush();
    expect(logs.lines()).toContainEqual(
      expect.objectContaining({ event: "unit.failure", code: "STORE_UNAVAILABLE" }),
    );
  });
});

describe("an end-route-shaped handler in unavailable mode (R-02)", () => {
  let env: ApiEnv;
  beforeEach(async () => {
    env = await apiEnv();
  });
  afterEach(async () => {
    await env.cleanup();
  });

  it("answers within 10 s with a counter write that never resolves, and the count is dropped", async () => {
    process.env[AFTER_RESPONSE_ENV] = "unavailable";
    const cookie = await openSession();
    jest.useFakeTimers({ doNotFake: ["setImmediate", "queueMicrotask", "nextTick"] });
    const counted: string[] = [];
    const endRoute = boundary(
      {
        changesState: true,
        session: "required",
        activity: false,
        resolvePurpose: "discard",
        deadlineMs: 10_000,
        input: routeInput(),
        onOutcome: async () => {
          // The counter write never finishes, so the count after it is never made.
          await new Promise<void>(() => undefined);
          counted.push("call");
        },
      },
      async () => ok(replyEmpty(202)),
    );
    const startedAt = Date.now();
    let answeredAt: number | undefined;
    const answer = call(endRoute, "DELETE", "/session", { cookie }).then((response) => {
      answeredAt = Date.now();
      return response;
    });
    await jest.advanceTimersByTimeAsync(10_000);
    const response = await answer;
    expect(response.status).toBe(202);
    expect(answeredAt).toBeDefined();
    expect((answeredAt ?? Infinity) - startedAt).toBeLessThanOrEqual(10_000);
    expect(counted).toEqual([]);
    expect(logs.lines()).toContainEqual(
      expect.objectContaining({ event: "unit.failure", code: "TIMED_OUT" }),
    );
  });

  it("answers the same in available mode, with the hook handed to after()", async () => {
    process.env[AFTER_RESPONSE_ENV] = "available";
    const cookie = await openSession();
    const hook = jest.fn(async () => okVoid());
    const endRoute = boundary(
      {
        changesState: true,
        session: "required",
        activity: false,
        input: routeInput({ body: z.undefined() }),
        onOutcome: hook,
      },
      async () => ok(replyEmpty(202)),
    );
    // Outside a request scope after() throws, so the hook runs at once (the route tests' case).
    expect((await call(endRoute, "DELETE", "/session", { cookie })).status).toBe(202);
    await flush();
    expect(hook).toHaveBeenCalledWith({ ok: true }, expect.anything());
  });
});
