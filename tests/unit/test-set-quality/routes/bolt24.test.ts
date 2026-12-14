// The Bolt 24 routes in-process (code-generation Step 23; NFR7.5, NFR7.14, NFR18.4): the Origin
// check, the staff session, roles with their access-log entries, step-up, body limits, the strict
// reader's codes, the security and file headers, one entry per page served, and the health route.
// The process container with the in-process fake provider; synthetic data only.
import { fail } from "@/contracts/server/errors/result";
import type { StaffId, TestBillId } from "@/contracts/types/ids";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";
import {
  body,
  Browser,
  FOREIGN,
  makeStale,
  routeEnv,
  SITE,
  STAFF,
  type RouteEnv,
} from "../../rules-access/routes/routeHarness";
import { COVERAGE, fixture, newConsent, syntheticBill } from "../scenario";
import { envelopeFor, pagesOf } from "../fixtures/envelopes";

jest.setTimeout(60_000);

interface Send {
  readonly origin?: string | null;
  readonly json?: unknown;
  readonly bytes?: BodyInit;
  readonly headers?: Record<string, string>;
  readonly params?: Record<string, string>;
  readonly query?: string;
}

/** Calls a test-set route as Next.js would, with the browser's cookies. */
async function call(browser: Browser | undefined, path: string, method: string, o: Send = {}) {
  const handler = TEST_SET_ROUTES[path]?.[method];
  if (!handler) throw new Error(`no route ${method} ${path}`);
  const headers = new Headers(o.headers);
  const origin = o.origin === undefined ? (method === "GET" ? null : SITE) : o.origin;
  if (origin) headers.set("Origin", origin);
  const cookie = browser?.cookieHeader();
  if (cookie) headers.set("Cookie", cookie);
  let payload: BodyInit | undefined;
  if (o.json !== undefined) {
    payload = JSON.stringify(o.json);
    headers.set("Content-Type", "application/json");
  } else if (o.bytes !== undefined) {
    payload = o.bytes;
    headers.set("Content-Type", "application/octet-stream");
  }
  const params = o.params ?? {};
  const concrete = path.replace(/\{(\w+)\}/g, (_m, n: string) =>
    encodeURIComponent(params[n] ?? ""),
  );
  const request = new Request(`${SITE}/internal/api${concrete}${o.query ?? ""}`, {
    method,
    headers,
    body: payload,
    ...(payload instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
  return handler(request, { params: Promise.resolve(params) });
}

async function signedIn(env: RouteEnv, subject: string): Promise<Browser> {
  const browser = new Browser();
  const answer = await browser.signIn(env.provider, subject);
  if (answer.status !== 302) throw new Error(`sign-in ${answer.status}`);
  return browser;
}

async function staffIdOf(env: RouteEnv, browser: Browser): Promise<StaffId> {
  const active = await env.container.rulesAccess.access.session(browser.jar.get("hbc_staff"));
  if (!active.ok) throw new Error("no session");
  return active.value.account.staffId;
}

function expectSecurityHeaders(answer: Response) {
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
  expect(answer.headers.get("referrer-policy")).toBe("no-referrer");
}

/** Every Bolt 24 staff route with a request that reaches the unit. */
const BILL = "tbl_ROUTEBILLAAAAAAAAAAAAA";
const UPLOAD = "upl_ROUTEUPLOADAAAAAAAAAAA";
const STAFF_ROUTES: readonly [string, string, Send][] = [
  ["/test-bills", "GET", {}],
  ["/test-bills", "POST", { json: { source: "synthetic", ...syntheticBill(0) } }],
  ["/test-bills/coverage", "GET", {}],
  ["/test-bills/{testBillId}", "GET", { params: { testBillId: BILL } }],
  [
    "/test-bills/{testBillId}/uploads",
    "POST",
    {
      params: { testBillId: BILL },
      json: { pageNumber: 1, format: "png", totalBytes: 1, chunkCount: 1 },
    },
  ],
  [
    "/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}",
    "PUT",
    { params: { testBillId: BILL, uploadId: UPLOAD, n: "1" }, bytes: new Uint8Array(1) },
  ],
  [
    "/test-bills/{testBillId}/uploads/{uploadId}/complete",
    "POST",
    { params: { testBillId: BILL, uploadId: UPLOAD } },
  ],
  ["/test-bills/{testBillId}/pages/{page}", "GET", { params: { testBillId: BILL, page: "1" } }],
  [
    "/test-bills/{testBillId}/identifier-check",
    "POST",
    { params: { testBillId: BILL }, json: { outcome: "no-identifier" } },
  ],
  [
    "/test-bills/{testBillId}/labels",
    "POST",
    { params: { testBillId: BILL }, json: { labels: envelopeFor(BILL as TestBillId) } },
  ],
  ["/test-bills/{testBillId}/differences", "GET", { params: { testBillId: BILL } }],
  [
    "/test-bills/{testBillId}/reconciliation",
    "POST",
    { params: { testBillId: BILL }, json: { resolution: { settlements: [] }, reason: "made-up" } },
  ],
  ["/residency-decision", "GET", {}],
  [
    "/residency-decision",
    "POST",
    {
      json: {
        decidedOn: "2026-12-10",
        summary: "made-up decision",
        whereRecorded: "made-up minutes",
      },
    },
  ],
];

describe("Bolt 24 routes: the boundary's checks", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => env.cleanup());

  it.each(STAFF_ROUTES.filter(([, m]) => m !== "GET"))(
    "%s %s answers 403 ORIGIN_REJECTED from a foreign Origin",
    async (path, method, send) => {
      const ops = await signedIn(env, STAFF.ops);
      const answer = await call(ops, path, method, { ...send, origin: FOREIGN });
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ORIGIN_REJECTED" });
      expectSecurityHeaders(answer);
    },
  );

  it.each(STAFF_ROUTES)("%s %s answers 401 with no session", async (path, method, send) => {
    const answer = await call(undefined, path, method, send);
    expect(answer.status).toBe(401);
    expect(await body(answer)).toMatchObject({ code: "NOT_SIGNED_IN" });
    expectSecurityHeaders(answer);
  });

  it.each(STAFF_ROUTES)(
    "%s %s answers 403 ROLE_DENIED for support, with an access-log entry",
    async (path, method, send) => {
      const support = await signedIn(env, STAFF.support);
      const before = env.store.dumpLog().length;
      const answer = await call(support, path, method, send);
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ROLE_DENIED" });
      const added = env.store.dumpLog().slice(before);
      expect(added.map((e) => e.action)).toEqual(["role-denied"]);
    },
  );

  it("refuses the residency decision STEP_UP_REQUIRED, with the step-up Link, after the role check; a fresh second factor records it (CN-TQ5)", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const [, , send] = STAFF_ROUTES.find(([p, m]) => p === "/residency-decision" && m === "POST")!;
    await makeStale(env, ops);
    const answer = await call(ops, "/residency-decision", "POST", send);
    expect(answer.status).toBe(401);
    expect(await body(answer)).toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(answer.headers.get("link")).toContain("/internal/api/auth/step-up");
    const admin = await signedIn(env, STAFF.admin);
    const denied = await call(admin, "/residency-decision", "POST", send);
    expect(await body(denied)).toMatchObject({ code: "ROLE_DENIED" });
    // A session signed in just now holds a second factor within 10 minutes.
    const fresh = await signedIn(env, STAFF.ops);
    const recorded = await call(fresh, "/residency-decision", "POST", send);
    expect(recorded.status).toBe(201);
    expect(await body(recorded)).toMatchObject({ decisionId: expect.stringMatching(/^rsd_/) });
    const again = await call(fresh, "/residency-decision", "POST", send);
    expect(await body(again)).toMatchObject({ code: "ALREADY_IN_FORCE" });
  });

  it("refuses a chunk whose Content-Length is over 4 MiB before reading, and cuts off a longer stream", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const params = { testBillId: BILL, uploadId: UPLOAD, n: "1" };
    let pulled = 0;
    const stream = (total: number) =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          if (pulled >= total) return c.close();
          pulled += 65_536;
          c.enqueue(new Uint8Array(65_536));
        },
      });
    const declared = await call(
      ops,
      "/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}",
      "PUT",
      {
        params,
        bytes: stream(CHUNK_SIZE * 2),
        headers: { "Content-Length": String(CHUNK_SIZE + 1) },
      },
    );
    expect(declared.status).toBe(422);
    expect(pulled).toBeLessThanOrEqual(65_536);
    pulled = 0;
    const streamed = await call(
      ops,
      "/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}",
      "PUT",
      {
        params,
        bytes: stream(CHUNK_SIZE * 3),
      },
    );
    expect(streamed.status).toBe(422);
    expect(pulled).toBeLessThan(CHUNK_SIZE * 2);
  });

  it("refuses a JSON body over 64 KiB, and a label body over 4 MiB", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const big = await call(ops, "/test-bills", "POST", { json: { pad: "x".repeat(70_000) } });
    expect(big.status).toBe(422);
    const labels = await call(ops, "/test-bills/{testBillId}/labels", "POST", {
      params: { testBillId: BILL },
      json: { pad: "x".repeat(4_200_000) },
    });
    expect(labels.status).toBe(422);
  });

  it("answers UNLISTED_FIELD and SCHEMA_VERSION_UNKNOWN from the unit's strict reader", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const unlisted = await call(ops, "/test-bills", "POST", {
      json: { source: "synthetic", ...syntheticBill(0), extra: true },
    });
    expect(await body(unlisted)).toMatchObject({ code: "UNLISTED_FIELD" });
    const routeField = await call(ops, "/test-bills", "POST", {
      json: { source: "synthetic", ...syntheticBill(0), staffId: "stf_SOMEONEELSEAAAAAAAAAAA" },
    });
    expect(await body(routeField)).toMatchObject({ code: "UNLISTED_FIELD" });
    const label = envelopeFor(BILL as TestBillId);
    const version = await call(ops, "/test-bills/{testBillId}/labels", "POST", {
      params: { testBillId: BILL },
      json: { labels: { ...label, schemaVersion: 2 } },
    });
    expect(await body(version)).toMatchObject({ code: "SCHEMA_VERSION_UNKNOWN" });
  });
});

describe("Bolt 24 routes: a synthetic walk-through", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => env.cleanup());

  it("registers, uploads, serves pages with file headers and one entry each, checks, labels and reconciles", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const ops2 = await signedIn(env, STAFF.ops2);
    const admin = await signedIn(env, STAFF.admin);
    const decided = await env.container.testSetQuality.recordTestSetupDecision(
      await staffIdOf(env, ops),
    );
    expect(decided.ok).toBe(true);
    const registered = await call(ops, "/test-bills", "POST", {
      json: { source: "consented", consent: newConsent(), coverage: COVERAGE },
    });
    expect(registered.status).toBe(201);
    const testBillId = (await body(registered)).testBillId as string;
    const png = fixture("pages/page-01.png");
    for (const page of pagesOf(0)) {
      const opened = await call(ops, "/test-bills/{testBillId}/uploads", "POST", {
        params: { testBillId },
        json: { pageNumber: page, format: "png", totalBytes: png.byteLength, chunkCount: 1 },
      });
      expect(opened.status).toBe(201);
      const uploadId = (await body(opened)).uploadId as string;
      const put = await call(ops, "/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}", "PUT", {
        params: { testBillId, uploadId, n: "1" },
        bytes: png as BodyInit,
      });
      expect(put.status).toBe(204);
      const done = await call(ops, "/test-bills/{testBillId}/uploads/{uploadId}/complete", "POST", {
        params: { testBillId, uploadId },
      });
      expect(done.status).toBe(200);
    }
    const before = env.store.dumpLog().length;
    const page = await call(admin, "/test-bills/{testBillId}/pages/{page}", "GET", {
      params: { testBillId, page: "1" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("image/png");
    expect(page.headers.get("content-disposition")).toBe('inline; filename="page-01.png"');
    expect(page.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
    expectSecurityHeaders(page);
    expect(new Uint8Array(await page.arrayBuffer())).toEqual(png);
    await call(admin, "/test-bills/{testBillId}/pages/{page}", "GET", {
      params: { testBillId, page: "2" },
    });
    const entries = env.store.dumpLog().slice(before);
    expect(entries.map((e) => [e.action, e.targetType])).toEqual([
      ["read", "test-bill"],
      ["read", "test-bill"],
    ]);
    const own = await call(ops, "/test-bills/{testBillId}/identifier-check", "POST", {
      params: { testBillId },
      json: { outcome: "no-identifier" },
    });
    expect(await body(own)).toMatchObject({ code: "SAME_PERSON" });
    const checked = await call(ops2, "/test-bills/{testBillId}/identifier-check", "POST", {
      params: { testBillId },
      json: { outcome: "no-identifier" },
    });
    expect(await body(checked)).toEqual({ state: "in-set" });
    const label = envelopeFor(testBillId as TestBillId);
    for (const b of [ops, admin]) {
      const sent = await call(b, "/test-bills/{testBillId}/labels", "POST", {
        params: { testBillId },
        json: { labels: label },
      });
      expect(sent.status).toBe(201);
    }
    const diffs = await call(ops, "/test-bills/{testBillId}/differences", "GET", {
      params: { testBillId },
    });
    expect(await body(diffs)).toEqual({ differences: [] });
    const reconciled = await call(ops, "/test-bills/{testBillId}/reconciliation", "POST", {
      params: { testBillId },
      json: { resolution: { settlements: [] }, reason: "the labels agree" },
    });
    expect(reconciled.status).toBe(201);
    const read = await call(admin, "/test-bills/{testBillId}", "GET", { params: { testBillId } });
    expect(await body(read)).toMatchObject({ state: "in-set", pages: pagesOf(0) });
    const list = await call(admin, "/test-bills", "GET", { query: "?limit=10" });
    expect(((await body(list)).rows as unknown[]).length).toBe(1);
    const coverage = await call(admin, "/test-bills/coverage", "GET");
    expect(coverage.status).toBe(200);
    const decision = await call(ops, "/residency-decision", "GET");
    expect(await body(decision)).toMatchObject({ inForce: true });
  });
});

describe("the test-set health route", () => {
  let env: RouteEnv;
  afterEach(async () => {
    delete process.env.TEST_SET_STORE_CLOSED;
    await env.cleanup();
  });

  it("needs no session, answers ok only, and writes no entry", async () => {
    env = await routeEnv();
    const before = env.store.dumpLog().length;
    const answer = await call(undefined, "/test-set/health", "GET");
    expect(answer.status).toBe(200);
    expect(await body(answer)).toEqual({ status: "ok" });
    expectSecurityHeaders(answer);
    expect(env.store.dumpLog().length).toBe(before);
  });

  it("asks the store and the file area once for 100 calls within 30 s", async () => {
    env = await routeEnv();
    const unit = env.container.testSetQuality;
    const ping = jest.spyOn(unit.deps.store, "ping");
    const exists = jest.spyOn(unit.deps.files, "exists");
    const answers = await Promise.all(
      Array.from({ length: 100 }, () => call(undefined, "/test-set/health", "GET")),
    );
    expect(answers.every((a) => a.status === 200)).toBe(true);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(exists).toHaveBeenCalledTimes(1);
  });

  it("answers degraded with the file area down", async () => {
    env = await routeEnv();
    jest
      .spyOn(env.container.testSetQuality.deps.files, "exists")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", "file area down"));
    const answer = await call(undefined, "/test-set/health", "GET");
    expect(answer.status).toBe(503);
    expect(await body(answer)).toEqual({ status: "degraded" });
  });

  it("answers degraded, and every route STORE_UNAVAILABLE, when the store is closed", async () => {
    process.env.TEST_SET_STORE_CLOSED = "1";
    env = await routeEnv();
    const answer = await call(undefined, "/test-set/health", "GET");
    expect(await body(answer)).toEqual({ status: "degraded" });
    const ops = await signedIn(env, STAFF.ops);
    const list = await call(ops, "/test-bills", "GET");
    expect(list.status).toBe(503);
    expect(await body(list)).toMatchObject({ code: "STORE_UNAVAILABLE" });
  });
});
