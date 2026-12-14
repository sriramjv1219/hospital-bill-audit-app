// The Bolt 25 routes in-process (code-generation Step 37; NFR7.5, BR11.1): the Step 23 checks
// (Origin, staff session, roles with their access-log entries, the strict reader, body limits,
// security headers) for every new route; the support role refused everywhere; a beta original
// reachable only through the quarantine routes and only by ops; the withdrawal answer naming
// `backupExpiresAt`; and STORE_UNAVAILABLE with the store closed. The process container with the
// in-process fake provider; the beta setting is off in every profile, so the hand-over is made
// through a second facade over the same store and file area with the setting on. Synthetic only.
import type { StaffId, TestBillId } from "@/contracts/types/ids";
import { BETA_CONSENT, ORIGINALS } from "../bolt25";
import { createTestSetQuality } from "@/units/test-set-quality";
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
import { COVERAGE, fixture, newConsent } from "../scenario";

jest.setTimeout(60_000);

interface Send {
  readonly origin?: string | null;
  readonly json?: unknown;
  readonly bytes?: BodyInit;
  readonly params?: Record<string, string>;
  readonly query?: string;
  readonly raw?: string;
}

/** Calls a test-set route as Next.js would, with the browser's cookies. */
async function call(browser: Browser | undefined, path: string, method: string, o: Send = {}) {
  const handler = TEST_SET_ROUTES[path]?.[method];
  if (!handler) throw new Error(`no route ${method} ${path}`);
  const headers = new Headers();
  const origin = o.origin === undefined ? (method === "GET" ? null : SITE) : o.origin;
  if (origin) headers.set("Origin", origin);
  const cookie = browser?.cookieHeader();
  if (cookie) headers.set("Cookie", cookie);
  let payload: BodyInit | undefined;
  if (o.raw !== undefined || o.json !== undefined) {
    payload = o.raw ?? JSON.stringify(o.json);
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
  });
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

/** Hands a synthetic PNG original over through a beta-on facade sharing the container's stores. */
async function betaBill(env: RouteEnv): Promise<{ testBillId: TestBillId; referenceCode: string }> {
  const beta = createTestSetQuality({ ...env.container.testSetQuality.deps, betaEnabled: true });
  const answer = await beta.acceptBetaOriginal({
    file: ORIGINALS.png(),
    documentType: "bill",
    betaConsentId: BETA_CONSENT,
  });
  if (!answer.ok) throw new Error(`hand-over: ${answer.error.code}`);
  return answer.value;
}

/** Every Bolt 25 staff route with a request that reaches the unit. */
const BILL = "tbl_ROUTEBILLAAAAAAAAAAAAA";
const STAFF_ROUTES: readonly [string, string, Send][] = [
  ["/test-bills/{testBillId}/withdrawal", "POST", { params: { testBillId: BILL }, json: {} }],
  ["/withdrawals", "POST", { json: { referenceCode: "SYNREF9999" } }],
  ["/quarantine", "GET", {}],
  ["/quarantine/{testBillId}/pages/{page}", "GET", { params: { testBillId: BILL, page: "1" } }],
  [
    "/quarantine/{testBillId}/redaction",
    "POST",
    { params: { testBillId: BILL }, json: { coverage: COVERAGE } },
  ],
];
const POSTS = STAFF_ROUTES.filter(([, m]) => m !== "GET");

describe("Bolt 25 routes: the boundary's checks", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => env.cleanup());

  it.each(POSTS)("%s %s answers 403 ORIGIN_REJECTED from a foreign Origin", async (p, m, send) => {
    const ops = await signedIn(env, STAFF.ops);
    const answer = await call(ops, p, m, { ...send, origin: FOREIGN });
    expect(answer.status).toBe(403);
    expect(await body(answer)).toMatchObject({ code: "ORIGIN_REJECTED" });
    expectSecurityHeaders(answer);
  });

  it.each(STAFF_ROUTES)("%s %s answers 401 with no session", async (p, m, send) => {
    const answer = await call(undefined, p, m, send);
    expect(answer.status).toBe(401);
    expect(await body(answer)).toMatchObject({ code: "NOT_SIGNED_IN" });
    expectSecurityHeaders(answer);
  });

  it.each(STAFF_ROUTES)(
    "%s %s answers 403 ROLE_DENIED for support, with one role-denied entry",
    async (p, m, send) => {
      const support = await signedIn(env, STAFF.support);
      const before = env.store.dumpLog().length;
      const answer = await call(support, p, m, send);
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ROLE_DENIED" });
      expectSecurityHeaders(answer);
      expect(
        env.store
          .dumpLog()
          .slice(before)
          .map((e) => e.action),
      ).toEqual(["role-denied"]);
    },
  );

  it.each(STAFF_ROUTES)(
    "%s %s answers 403 ROLE_DENIED for domain-admin: Bolt 25 is ops only",
    async (p, m, send) => {
      const admin = await signedIn(env, STAFF.admin);
      const answer = await call(admin, p, m, send);
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ROLE_DENIED" });
    },
  );

  it.each(POSTS)("%s %s answers UNLISTED_FIELD for an unlisted or route field", async (p, m, s) => {
    const ops = await signedIn(env, STAFF.ops);
    const json = { ...(s.json as object), extra: true };
    const unlisted = await call(ops, p, m, { ...s, json });
    expect(unlisted.status).toBe(422);
    expect(await body(unlisted)).toMatchObject({ code: "UNLISTED_FIELD" });
    const routeField = await call(ops, p, m, {
      ...s,
      json: { ...(s.json as object), staffId: "stf_SOMEONEELSEAAAAAAAAAAA" },
    });
    expect(await body(routeField)).toMatchObject({ code: "UNLISTED_FIELD" });
  });

  it.each(POSTS)("%s %s refuses a JSON body over 64 KiB", async (p, m, s) => {
    const ops = await signedIn(env, STAFF.ops);
    const answer = await call(ops, p, m, {
      ...s,
      raw: JSON.stringify({ pad: "x".repeat(70_000) }),
    });
    expect(answer.status).toBe(422);
  });

  it("refuses a query on the quarantine list and a page number outside 1 to 60", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const query = await call(ops, "/quarantine", "GET", { query: "?all=1" });
    expect(query.status).toBe(422);
    const page = await call(ops, "/quarantine/{testBillId}/pages/{page}", "GET", {
      params: { testBillId: BILL, page: "61" },
    });
    expect(page.status).toBe(422);
  });

  it("refuses a withdrawal by reference code without a recent second factor; a fresh one reaches the unit (CN-TQ5)", async () => {
    const ops = await signedIn(env, STAFF.ops);
    await makeStale(env, ops);
    const answer = await call(ops, "/withdrawals", "POST", {
      json: { referenceCode: "SYNREF9999" },
    });
    expect(answer.status).toBe(401);
    expect(await body(answer)).toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(answer.headers.get("link")).toContain("/internal/api/auth/step-up");
    const fresh = await signedIn(env, STAFF.ops);
    const unknown = await call(fresh, "/withdrawals", "POST", {
      json: { referenceCode: "SYNREF9999" },
    });
    expect(unknown.status).toBe(404);
    expect(await body(unknown)).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("Bolt 25 routes: a synthetic beta original and a withdrawal", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
    const ops = await signedIn(env, STAFF.ops);
    const decided = await env.container.testSetQuality.recordTestSetupDecision(
      await staffIdOf(env, ops),
    );
    if (!decided.ok) throw new Error(decided.error.code);
  });
  afterEach(async () => env.cleanup());

  it("shows the original to ops only through the quarantine routes, then saves the redaction", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const admin = await signedIn(env, STAFF.admin);
    const support = await signedIn(env, STAFF.support);
    const { testBillId } = await betaBill(env);

    const list = await call(ops, "/quarantine", "GET");
    expect(list.status).toBe(200);
    expectSecurityHeaders(list);
    expect((await body(list)).bills).toEqual([
      expect.objectContaining({ testBillId, fileFormat: "png", pageCount: 1 }),
    ]);
    for (const b of [admin, support]) {
      expect((await call(b, "/quarantine", "GET")).status).toBe(403);
      const page = await call(b, "/quarantine/{testBillId}/pages/{page}", "GET", {
        params: { testBillId, page: "1" },
      });
      expect(page.status).toBe(403);
    }

    // The register's page route never serves the original, to anyone.
    for (const b of [ops, admin]) {
      const registerPage = await call(b, "/test-bills/{testBillId}/pages/{page}", "GET", {
        params: { testBillId, page: "1" },
      });
      expect(registerPage.status).toBe(404);
    }

    const before = env.store.dumpLog().length;
    const page = await call(ops, "/quarantine/{testBillId}/pages/{page}", "GET", {
      params: { testBillId, page: "1" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("image/png");
    expect(page.headers.get("content-disposition")).toBe('inline; filename="page-01.png"');
    expect(page.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
    expectSecurityHeaders(page);
    expect(new Uint8Array(await page.arrayBuffer())).toEqual(ORIGINALS.png());
    expect(
      env.store
        .dumpLog()
        .slice(before)
        .map((e) => [e.action, e.targetType, e.targetId]),
    ).toEqual([["read", "test-bill", testBillId]]);
    const missing = await call(ops, "/quarantine/{testBillId}/pages/{page}", "GET", {
      params: { testBillId, page: "2" },
    });
    expect(missing.status).toBe(404);

    const early = await call(ops, "/quarantine/{testBillId}/redaction", "POST", {
      params: { testBillId },
      json: { coverage: COVERAGE },
    });
    expect(await body(early)).toMatchObject({ code: "VALIDATION_FAILED" });

    const png = fixture("pages/page-01.png");
    const opened = await call(ops, "/test-bills/{testBillId}/uploads", "POST", {
      params: { testBillId },
      json: { pageNumber: 1, format: "png", totalBytes: png.byteLength, chunkCount: 1 },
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

    const saved = await call(ops, "/quarantine/{testBillId}/redaction", "POST", {
      params: { testBillId },
      json: { coverage: COVERAGE },
    });
    expect(saved.status).toBe(200);
    expectSecurityHeaders(saved);
    expect(await body(saved)).toEqual({ state: "awaiting-check" });
    const gone = await call(ops, "/quarantine/{testBillId}/pages/{page}", "GET", {
      params: { testBillId, page: "1" },
    });
    expect(gone.status).toBe(404);
    expect((await body(await call(ops, "/quarantine", "GET"))).bills).toEqual([]);
  });

  it("answers a withdrawal 202 naming backupExpiresAt, and the same answer when repeated", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const registered = await call(ops, "/test-bills", "POST", {
      json: { source: "consented", consent: newConsent(), coverage: COVERAGE },
    });
    expect(registered.status).toBe(201);
    const testBillId = (await body(registered)).testBillId as string;
    const wrongCode = await call(ops, "/test-bills/{testBillId}/withdrawal", "POST", {
      params: { testBillId },
      json: { referenceCode: "WRONGCODE1" },
    });
    expect(wrongCode.status).toBe(404);
    const answer = await call(ops, "/test-bills/{testBillId}/withdrawal", "POST", {
      params: { testBillId },
      json: {},
    });
    expect(answer.status).toBe(202);
    expectSecurityHeaders(answer);
    const withdrawn = await body(answer);
    expect(withdrawn).toEqual({
      withdrawalId: expect.stringMatching(/^wdr_/),
      testBillId,
      backupExpiresAt: expect.any(String),
    });
    expect(Date.parse(withdrawn.backupExpiresAt as string)).toBeGreaterThan(Date.now());
    const again = await call(ops, "/test-bills/{testBillId}/withdrawal", "POST", {
      params: { testBillId },
      json: {},
    });
    expect(again.status).toBe(202);
    expect(await body(again)).toEqual(withdrawn);
    const read = await call(ops, "/test-bills/{testBillId}", "GET", { params: { testBillId } });
    expect(await body(read)).toMatchObject({ state: "withdrawn" });
  });

  it("withdraws every bill of a consent by its reference code with a fresh second factor, end to end (BR6.6; CN-TQ5)", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const consent = newConsent();
    const first = await call(ops, "/test-bills", "POST", {
      json: { source: "consented", consent, coverage: COVERAGE },
    });
    const firstId = (await body(first)).testBillId as string;
    const second = await call(ops, "/test-bills", "POST", {
      json: {
        source: "consented",
        consent: { new: { ...consent.new, referenceCode: `${consent.new.referenceCode}B` } },
        coverage: COVERAGE,
      },
    });
    expect(second.status).toBe(201);
    await makeStale(env, ops);
    const stale = await call(ops, "/withdrawals", "POST", {
      json: { referenceCode: consent.new.referenceCode },
    });
    expect(stale.status).toBe(401);
    const fresh = await signedIn(env, STAFF.ops);
    const answer = await call(fresh, "/withdrawals", "POST", {
      json: { referenceCode: consent.new.referenceCode },
    });
    expect(answer.status).toBe(200);
    expectSecurityHeaders(answer);
    expect((await body(answer)).withdrawals).toEqual([
      expect.objectContaining({ testBillId: firstId, backupExpiresAt: expect.any(String) }),
    ]);
    const read = await call(fresh, "/test-bills/{testBillId}", "GET", {
      params: { testBillId: firstId },
    });
    expect(await body(read)).toMatchObject({ state: "withdrawn" });
  });

  it("withdraws a beta bill by its own reference code", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const { testBillId, referenceCode } = await betaBill(env);
    const answer = await call(ops, "/test-bills/{testBillId}/withdrawal", "POST", {
      params: { testBillId },
      json: { referenceCode },
    });
    expect(answer.status).toBe(202);
    expect(await body(answer)).toMatchObject({ testBillId, backupExpiresAt: expect.any(String) });
    const page = await call(ops, "/quarantine/{testBillId}/pages/{page}", "GET", {
      params: { testBillId, page: "1" },
    });
    expect(page.status).toBe(404);
  });
});

describe("Bolt 25 routes with the store closed", () => {
  let env: RouteEnv;
  afterEach(async () => {
    delete process.env.TEST_SET_STORE_CLOSED;
    await env.cleanup();
  });

  it.each(STAFF_ROUTES.filter(([p]) => p !== "/withdrawals"))(
    "%s %s answers 503 STORE_UNAVAILABLE",
    async (p, m, send) => {
      process.env.TEST_SET_STORE_CLOSED = "1";
      env = await routeEnv();
      const ops = await signedIn(env, STAFF.ops);
      const answer = await call(ops, p, m, send);
      expect(answer.status).toBe(503);
      expect(await body(answer)).toMatchObject({ code: "STORE_UNAVAILABLE" });
      expectSecurityHeaders(answer);
    },
  );

  it("answers the by-code withdrawal STORE_UNAVAILABLE before the step-up check", async () => {
    process.env.TEST_SET_STORE_CLOSED = "1";
    env = await routeEnv();
    const ops = await signedIn(env, STAFF.ops);
    const answer = await call(ops, "/withdrawals", "POST", {
      json: { referenceCode: "SYNREF9999" },
    });
    expect(answer.status).toBe(503);
    expect(await body(answer)).toMatchObject({ code: "STORE_UNAVAILABLE" });
  });
});
