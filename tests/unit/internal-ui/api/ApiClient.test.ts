// internal-ui code-generation Step 17 (NFR7.4; security-design section 4): the client builds only
// relative paths from operation keys, keeps the 15/30/60 s timeouts, retries a read once, tells the
// two kinds of 401 apart and pauses the tab for 60 s after a 429. A recording fetch and a fake clock.
import {
  API_PREFIX,
  ApiClient,
  pathFor,
  queryFor,
  RATE_LIMIT_PAUSE_MS,
  READ_RETRY_DELAY_MS,
  stepUpAddressOf,
  tabClient,
  TIMEOUTS_MS,
} from "@/units/internal-ui/api/ApiClient";
import type { OperationKey } from "@/units/internal-ui/api/operationKeys";

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

const json = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

function harness(answers: (Response | Error | (() => Promise<Response>))[]) {
  const sent: Sent[] = [];
  const slept: number[] = [];
  const timers: { ms: number; controller: AbortController }[] = [];
  let clock = 1_000_000;
  const client = new ApiClient({
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      const next = answers.shift();
      if (next === undefined) throw new Error("no answer left");
      if (next instanceof Error) throw next;
      return typeof next === "function" ? next() : next;
    }) as typeof fetch,
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
    },
    timeout: (ms) => {
      const controller = new AbortController();
      timers.push({ ms, controller });
      return controller.signal;
    },
  });
  return {
    client,
    sent,
    slept,
    timers,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("paths", () => {
  it("builds the path from the key's template", () => {
    expect(pathFor("GET /rules/checks")).toBe("/rules/checks");
    expect(
      pathFor("PUT /test-bills/{testBillId}/label-draft" as OperationKey, {
        testBillId: "tbl_A",
      }),
    ).toBe("/test-bills/tbl_A/label-draft");
  });

  it("refuses a missing or unsafe path value", () => {
    const key = "GET /test-bills/{testBillId}/labelling" as OperationKey;
    expect(() => pathFor(key)).toThrow("{testBillId}");
    expect(() => pathFor(key, { testBillId: "../accounts" })).toThrow();
    expect(() => pathFor(key, { testBillId: "a/b" })).toThrow();
  });

  it("writes a sorted query without undefined fields", () => {
    expect(queryFor({ state: "in-set", after: undefined, limit: 50, realOnly: true })).toBe(
      "?limit=50&realOnly=true&state=in-set",
    );
    expect(queryFor({})).toBe("");
    expect(queryFor()).toBe("");
  });

  it("takes a step-up address only when it is a path on this site", () => {
    expect(stepUpAddressOf('</internal/api/auth/step-up?returnTo=%2Fx>; rel="step-up"')).toBe(
      "/internal/api/auth/step-up?returnTo=%2Fx",
    );
    expect(stepUpAddressOf("<https://attacker.example/x>; rel=step-up")).toBeUndefined();
    expect(stepUpAddressOf('<//attacker.example/x>; rel="step-up"')).toBeUndefined();
    expect(stepUpAddressOf('</x>; rel="next"')).toBeUndefined();
    expect(stepUpAddressOf(null)).toBeUndefined();
  });
});

describe("ApiClient", () => {
  it("sends a read to a relative path, same-origin, uncached and with no redirect", async () => {
    const h = harness([json(200, { rows: [] })]);
    const answer = await h.client.call("GET /rules/checks", { query: { limit: 5 } });
    expect(answer).toMatchObject({ ok: true, status: 200, data: { rows: [] } });
    expect(h.sent[0]!.url).toBe(`${API_PREFIX}/rules/checks?limit=5`);
    expect(h.sent[0]!.init).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    expect(h.sent[0]!.init.body).toBeUndefined();
    expect(h.timers[0]!.ms).toBe(TIMEOUTS_MS.read);
  });

  it("sends a write as JSON with the write timeout", async () => {
    const h = harness([json(201, { changeId: "chg_1" })]);
    await h.client.call("POST /rules/changes", { body: { reason: "r" } });
    expect(h.sent[0]!.init.body).toBe('{"reason":"r"}');
    expect((h.sent[0]!.init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    expect(h.timers[0]!.ms).toBe(TIMEOUTS_MS.write);
  });

  it("sends keepalive only when asked (the label draft's leaving save, Group 3)", async () => {
    const h = harness([json(200, { revision: 1 }), json(200, { revision: 2 })]);
    const params = { testBillId: "tbl_UUUUUUUUUUUUUUUUUUUUUU" };
    await h.client.call("PUT /test-bills/{testBillId}/label-draft", {
      params,
      body: {},
      keepalive: true,
    });
    await h.client.call("PUT /test-bills/{testBillId}/label-draft", { params, body: {} });
    expect(h.sent[0]!.init.keepalive).toBe(true);
    expect("keepalive" in h.sent[1]!.init).toBe(false);
  });

  it("reads a success as bytes when asked (export parts, Group 4), and a refusal as JSON", async () => {
    const tar = new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "Content-Type": "application/x-tar" },
    });
    const h = harness([tar, json(401, { code: "STEP_UP_REQUIRED" })]);
    const params = { exportId: "exp_UUUUUUUUUUUUUUUUUUUUUU", n: 2 };
    const answer = await h.client.call<Blob>("GET /exports/{exportId}/parts/{n}", {
      params,
      binary: true,
    });
    expect(answer.ok).toBe(true);
    if (answer.ok) expect((answer.data as Blob).size).toBe(3);
    expect((h.sent[0]!.init.headers as Record<string, string>).Accept).toBe(
      "application/x-tar, application/json",
    );
    const refused = await h.client.call("GET /exports/{exportId}/parts/{n}", {
      params: { ...params, n: 1 },
      binary: true,
    });
    expect(refused).toMatchObject({ ok: false, code: "STEP_UP_REQUIRED", kind: "step-up" });
  });

  it("answers NETWORK when the bytes of a success cannot be read", async () => {
    const broken = new Response("x", { status: 200 });
    Object.defineProperty(broken, "blob", { value: () => Promise.reject(new Error("cut")) });
    const h = harness([broken]);
    const answer = await h.client.call("GET /exports/{exportId}/parts/{n}", {
      params: { exportId: "exp_UUUUUUUUUUUUUUUUUUUUUU", n: 1 },
      binary: true,
    });
    expect(answer).toMatchObject({ ok: false, code: "NETWORK" });
  });

  it("sends an upload chunk as bytes with the chunk timeout", async () => {
    const h = harness([json(204)]);
    const key = OPERATION_CHUNK;
    const answer = await h.client.call(key, {
      params: { testBillId: "tbl_A", uploadId: "upl_A", n: 1 },
      body: new Uint8Array([1, 2]),
    });
    expect(answer).toMatchObject({ ok: true, status: 204, data: undefined });
    expect((h.sent[0]!.init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/octet-stream",
    );
    expect(h.timers[0]!.ms).toBe(TIMEOUTS_MS.chunk);
  });

  it("refuses a key that is not an operation", async () => {
    const h = harness([]);
    await expect(h.client.call("GET https://attacker.example/x" as OperationKey)).rejects.toThrow(
      "unknown operation",
    );
    expect(h.sent).toHaveLength(0);
  });

  it("retries a read once after 1 s when the network fails or the API answers 502 or 504", async () => {
    for (const first of [new TypeError("offline"), json(502), json(504)]) {
      const h = harness([first, json(200, { ok: 1 })]);
      expect(await h.client.call("GET /rules/checks")).toMatchObject({ ok: true });
      expect(h.sent).toHaveLength(2);
      expect(h.slept).toEqual([READ_RETRY_DELAY_MS]);
    }
  });

  it("never retries a write", async () => {
    const h = harness([json(502, { code: "INTERNAL" })]);
    expect(await h.client.call("POST /rules/changes", { body: {} })).toMatchObject({
      ok: false,
      status: 502,
      kind: "unavailable",
    });
    expect(h.sent).toHaveLength(1);
  });

  it("retries a read only once", async () => {
    const h = harness([json(503), new TypeError("x")]);
    expect(await h.client.call("GET /rules/checks")).toMatchObject({ status: 503 });
    const g = harness([new TypeError("x"), new TypeError("y")]);
    expect(await g.client.call("GET /rules/checks")).toMatchObject({ code: "NETWORK" });
    expect(g.sent).toHaveLength(2);
  });

  it("tells a signed-out 401 from a step-up 401", async () => {
    const h = harness([
      json(401, { code: "NOT_SIGNED_IN" }),
      json(
        401,
        { code: "STEP_UP_REQUIRED" },
        { Link: '</internal/api/auth/step-up?returnTo=%2Finternal>; rel="step-up"' },
      ),
    ]);
    expect(await h.client.call("GET /rules/checks")).toMatchObject({
      kind: "session-ended",
      code: "NOT_SIGNED_IN",
    });
    expect(
      await h.client.call("PUT /rules/checks/{checkId}/state", {
        params: { checkId: "LOS-01" },
        body: {},
      }),
    ).toMatchObject({
      kind: "step-up",
      stepUpAddress: "/internal/api/auth/step-up?returnTo=%2Finternal",
    });
  });

  it("pauses the whole tab for 60 s after a 429", async () => {
    const h = harness([json(429, { code: "RATE_LIMITED" }), json(200, {})]);
    expect(await h.client.call("POST /rules/changes", { body: {} })).toMatchObject({
      kind: "rate-limited",
      code: "RATE_LIMITED",
    });
    expect(h.client.pauseEndsAt()).toBeDefined();
    expect(await h.client.call("GET /rules/checks")).toMatchObject({ code: "PAUSED" });
    expect(h.sent).toHaveLength(1);
    h.advance(RATE_LIMIT_PAUSE_MS);
    expect(h.client.pauseEndsAt()).toBeUndefined();
    expect(await h.client.call("GET /rules/checks")).toMatchObject({ ok: true });
  });

  it("answers TIMEOUT when its timer fires and ABORTED when the caller aborts", async () => {
    const hang = (signal: AbortSignal) =>
      new Promise<Response>((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    const h = harness([]);
    const fetchSpy = jest.fn((_url: string, init: RequestInit) => hang(init.signal!));
    (h.client as unknown as { fetch: unknown }).fetch = fetchSpy;
    const timed = h.client.call("POST /rules/changes", { body: {} });
    h.timers[0]!.controller.abort();
    expect(await timed).toMatchObject({ code: "TIMEOUT", kind: "unavailable" });

    const controller = new AbortController();
    const aborted = h.client.call("GET /rules/checks", { signal: controller.signal });
    controller.abort();
    expect(await aborted).toMatchObject({ code: "ABORTED" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("passes on the API's problems and details, and INTERNAL for an answer without a code", async () => {
    const h = harness([
      json(400, { code: "VALIDATION_FAILED", problems: [{ field: "reason" }], details: { a: 1 } }),
      new Response("not json", { status: 500 }),
    ]);
    expect(await h.client.call("POST /rules/changes", { body: {} })).toEqual({
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      kind: "refused",
      problems: [{ field: "reason" }],
      details: { a: 1 },
    });
    expect(await h.client.call("POST /rules/changes", { body: {} })).toMatchObject({
      code: "INTERNAL",
      kind: "unavailable",
    });
  });

  it("has one shared client per tab", () => {
    expect(tabClient()).toBe(tabClient());
  });

  it("uses the global fetch and a real timer by default", async () => {
    const spy = jest.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { a: 1 }));
    expect(await new ApiClient().call("GET /health")).toMatchObject({ ok: true });
    expect(spy).toHaveBeenCalledWith("/internal/api/health", expect.any(Object));
    spy.mockRestore();
  });
});

const OPERATION_CHUNK =
  "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}" as OperationKey;
