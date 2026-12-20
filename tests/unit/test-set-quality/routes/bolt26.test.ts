// The Bolt 26 routes in-process (code-generation Step 53; NFR7.5, NFR7.11; CN-TQ2): the Step 23
// checks (Origin, staff session, roles with their access-log entries, the strict reader, body
// limits, security headers) for every new route; PROMOTION_GATE_FAILED with its ordered shortfalls
// and a promotion applied through the real rules-access; EXPORT_TOO_LARGE; an export built and
// served in parts, part 1 needing a fresh second factor, later parts refused once it is 10 minutes
// old, an aborted part leaving `partsServed` unchanged, and NOT_FOUND after the download. The
// process container with the in-process fake provider. Synthetic stand-in pages only.
import type { StaffId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import type { StaffAccount } from "@/units/rules-access/model/access";
import {
  SAMPLE_STAFF_ID,
  loadSampleLibrary,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { ok } from "@/contracts/server/errors/result";
import { billPageKey } from "@/units/test-set-quality/files/keys";
import type { InMemoryObjectStore } from "@/units/test-set-quality";
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";
import { EXPORT_PART_BYTES } from "@/units/test-set-quality/model/runs";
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
import { c5File, CAL_01 } from "../bolt26";
import { envelopeFor, pagesOf } from "../fixtures/envelopes";
import { COVERAGE, fixture, newConsent, syntheticBill } from "../scenario";

jest.setTimeout(60_000);

interface Send {
  readonly origin?: string | null;
  readonly json?: unknown;
  readonly raw?: string;
  readonly params?: Record<string, string>;
  readonly query?: string;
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

async function sessionOf(
  env: RouteEnv,
  browser: Browser,
): Promise<{ staffId: StaffId; staffSessionId: StaffSessionId }> {
  const active = await env.container.rulesAccess.access.session(browser.jar.get("hbc_staff"));
  if (!active.ok) throw new Error("no session");
  return {
    staffId: active.value.account.staffId,
    staffSessionId: active.value.session.staffSessionId,
  };
}

function expectSecurityHeaders(answer: Response) {
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
  expect(answer.headers.get("referrer-policy")).toBe("no-referrer");
}

const RUN = "arn_ROUTERUNAAAAAAAAAAAAAA";
const PROMOTION = "prm_ROUTEPROMOTIONAAAAAAAA";
const EXPORT = "exp_ROUTEEXPORTAAAAAAAAAAA";
const BILL = "tbl_ROUTEBILLAAAAAAAAAAAAA";
/** Every Bolt 26 staff route with a request that reaches the unit, and its roles. */
const STAFF_ROUTES: readonly [string, string, Send, "ops" | "labellers"][] = [
  ["/accuracy-runs", "GET", {}, "labellers"],
  ["/accuracy-runs", "POST", { json: c5File([BILL as TestBillId]) }, "ops"],
  ["/accuracy-runs/{runId}", "GET", { params: { runId: RUN } }, "labellers"],
  ["/promotions", "GET", {}, "labellers"],
  ["/promotions", "POST", { json: { checkId: CAL_01, accuracyRunId: RUN } }, "ops"],
  ["/promotions/{promotionId}", "GET", { params: { promotionId: PROMOTION } }, "labellers"],
  ["/dashboard", "GET", {}, "labellers"],
  ["/exports", "POST", { json: { testBillIds: [BILL] } }, "ops"],
  ["/exports/{exportId}", "GET", { params: { exportId: EXPORT } }, "ops"],
  ["/exports/{exportId}/parts/{n}", "GET", { params: { exportId: EXPORT, n: "1" } }, "ops"],
];
const POSTS = STAFF_ROUTES.filter(([, m]) => m === "POST");
const OPS_ONLY = STAFF_ROUTES.filter(([, , , r]) => r === "ops");

describe("Bolt 26 routes: the boundary's checks", () => {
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

  it.each(OPS_ONLY)(
    "%s %s answers 403 ROLE_DENIED for a domain admin (ops only)",
    async (p, m, send) => {
      const admin = await signedIn(env, STAFF.admin);
      const answer = await call(admin, p, m, send);
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ROLE_DENIED" });
    },
  );

  it.each(POSTS.filter(([p]) => p !== "/accuracy-runs"))(
    "%s %s answers UNLISTED_FIELD for an unlisted or route field",
    async (p, m, s) => {
      const ops = await signedIn(env, STAFF.ops);
      const unlisted = await call(ops, p, m, {
        ...s,
        json: { ...(s.json as object), extra: true },
      });
      expect(unlisted.status).toBe(422);
      expect(await body(unlisted)).toMatchObject({ code: "UNLISTED_FIELD" });
      for (const field of ["staffId", "staffSessionId"]) {
        const routeField = await call(ops, p, m, {
          ...s,
          json: { ...(s.json as object), [field]: "stf_SOMEONEELSEAAAAAAAAAAA" },
        });
        expect(await body(routeField)).toMatchObject({ code: "UNLISTED_FIELD" });
      }
    },
  );

  it("reads a result file strictly: unknown version, unlisted field; limits the body to 4 MiB", async () => {
    const ops = await signedIn(env, STAFF.ops);
    const version = await call(ops, "/accuracy-runs", "POST", { json: { schemaVersion: 9, x: 1 } });
    expect(await body(version)).toMatchObject({ code: "SCHEMA_VERSION_UNKNOWN" });
    const unlisted = await call(ops, "/accuracy-runs", "POST", {
      json: { ...c5File([BILL as TestBillId]), patient: "Synthetic" },
    });
    expect(await body(unlisted)).toMatchObject({ code: "UNLISTED_FIELD" });
    const large = await call(ops, "/accuracy-runs", "POST", {
      raw: JSON.stringify({ pad: "x".repeat(4_200_000) }),
    });
    expect(large.status).toBe(422);
    // Other Bolt 26 bodies keep the 64 KiB default.
    const promotion = await call(ops, "/promotions", "POST", {
      raw: JSON.stringify({ pad: "x".repeat(70_000) }),
    });
    expect(promotion.status).toBe(422);
  });

  it("refuses a query, a path ID of the wrong kind and a part number outside 1 to 512", async () => {
    const ops = await signedIn(env, STAFF.ops);
    expect((await call(ops, "/dashboard", "GET", { query: "?all=1" })).status).toBe(422);
    const wrong = await call(ops, "/accuracy-runs/{runId}", "GET", {
      params: { runId: PROMOTION },
    });
    expect(await body(wrong)).toMatchObject({ code: "VALIDATION_FAILED" });
    const part = await call(ops, "/exports/{exportId}/parts/{n}", "GET", {
      params: { exportId: EXPORT, n: "513" },
    });
    expect(part.status).toBe(422);
  });

  it("answers the dashboard no-run-yet with ratings, never cached", async () => {
    const admin = await signedIn(env, STAFF.admin);
    const answer = await call(admin, "/dashboard", "GET");
    expect(answer.status).toBe(200);
    expectSecurityHeaders(answer);
    expect(await body(answer)).toMatchObject({ state: "no-run-yet", pendingPromotions: [] });
  });
});

describe("Bolt 26 routes: runs, promotions and exports end to end", () => {
  let env: RouteEnv;
  let ops: Browser;
  let ops2: Browser;
  let admin: Browser;
  beforeEach(async () => {
    env = await routeEnv();
    ops = await signedIn(env, STAFF.ops);
    ops2 = await signedIn(env, STAFF.ops2);
    admin = await signedIn(env, STAFF.admin);
    const decided = await env.container.testSetQuality.recordTestSetupDecision(
      (await sessionOf(env, ops)).staffId,
    );
    if (!decided.ok) throw new Error(decided.error.code);
  });
  afterEach(async () => env.cleanup());

  /** A consented bill uploaded, checked, labelled twice alike and reconciled, through the routes. */
  async function reconciled(): Promise<TestBillId> {
    const registered = await call(ops, "/test-bills", "POST", {
      json: { source: "consented", consent: newConsent(), coverage: COVERAGE },
    });
    const testBillId = (await body(registered)).testBillId as TestBillId;
    const png = fixture("pages/page-01.png");
    for (const page of pagesOf(0)) {
      const opened = await call(ops, "/test-bills/{testBillId}/uploads", "POST", {
        params: { testBillId },
        json: { pageNumber: page, format: "png", totalBytes: png.byteLength, chunkCount: 1 },
      });
      const uploadId = (await body(opened)).uploadId as string;
      const handler =
        TEST_SET_ROUTES["/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}"]!.PUT!;
      const headers = new Headers({ Origin: SITE, Cookie: ops.cookieHeader() ?? "" });
      headers.set("Content-Type", "application/octet-stream");
      const put = await handler(
        new Request(`${SITE}/internal/api/test-bills/${testBillId}/uploads/${uploadId}/chunks/1`, {
          method: "PUT",
          headers,
          body: png as BodyInit,
        }),
        { params: Promise.resolve({ testBillId, uploadId, n: "1" }) },
      );
      expect(put.status).toBe(204);
      const done = await call(ops, "/test-bills/{testBillId}/uploads/{uploadId}/complete", "POST", {
        params: { testBillId, uploadId },
      });
      expect(done.status).toBe(200);
    }
    await call(ops2, "/test-bills/{testBillId}/identifier-check", "POST", {
      params: { testBillId },
      json: { outcome: "no-identifier" },
    });
    for (const b of [ops, admin]) {
      await call(b, "/test-bills/{testBillId}/labels", "POST", {
        params: { testBillId },
        json: { labels: envelopeFor(testBillId) },
      });
    }
    const r = await call(ops, "/test-bills/{testBillId}/reconciliation", "POST", {
      params: { testBillId },
      json: { resolution: { settlements: [] }, reason: "the labels agree" },
    });
    expect(r.status).toBe(201);
    return testBillId;
  }

  /** The synthetic sample library loaded, and the version in force (rules-access launch load). */
  async function libraryVersion(): Promise<string> {
    const builder: StaffAccount = {
      staffId: SAMPLE_STAFF_ID,
      displayName: "Synthetic Setup Owner",
      roles: ["ops", "domain-admin"],
      issuer: env.provider.issuer,
      subject: "synthetic-route-builder",
      active: true,
      createdAt: new Date().toISOString(),
    };
    if (!env.store.seedAccount(builder)) throw new Error("seed refused");
    const loaded = await loadSampleLibrary(env.container.rulesAccess);
    if (!loaded.ok) throw new Error("sample load failed");
    const basis = await env.container.rulesAccess.promotionBasis({
      checkId: CAL_01,
      sinceVersion: "1.2026-01-01",
    });
    if (!basis.ok) throw new Error(`basis: ${basis.error.code}`);
    expect(basis.value.checkState).not.toBe("live");
    return basis.value.versionInForce;
  }

  it("imports runs, refuses a synthetic-only promotion with the ordered shortfalls, and applies one on a real bill", async () => {
    const version = await libraryVersion();
    const synthetic = syntheticBill(0);
    const reg = await call(ops, "/test-bills", "POST", {
      json: { source: "synthetic", ...synthetic },
    });
    expect(reg.status).toBe(201);
    const syntheticRun = await call(ops, "/accuracy-runs", "POST", {
      json: c5File([synthetic.testBillId], {
        runId: "run-route-syn",
        ruleLibraryVersion: version,
        ranAt: new Date(Date.now() - 60_000).toISOString(),
        perCheck: [
          {
            checkId: CAL_01,
            billsWithError: 9,
            billsWithout: 29,
            precision: 0.8,
            missedIssueRate: 0.1,
          },
        ],
      }),
    });
    expect(syntheticRun.status).toBe(201);
    const synRunId = (await body(syntheticRun)).accuracyRunId as string;
    const again = await call(ops, "/accuracy-runs", "POST", {
      json: c5File([synthetic.testBillId], {
        runId: "run-route-syn",
        ruleLibraryVersion: version,
        ranAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    });
    expect(await body(again)).toMatchObject({ code: "ALREADY_IMPORTED" });
    const refused = await call(ops, "/promotions", "POST", {
      json: { checkId: CAL_01, accuracyRunId: synRunId },
    });
    expect(refused.status).toBe(422);
    expect(await body(refused)).toMatchObject({
      code: "PROMOTION_GATE_FAILED",
      details: {
        shortfalls: [
          { kind: "no-real-bills", measured: 0, required: 1 },
          { kind: "bills-with-error", measured: 9, required: 10 },
          { kind: "bills-without", measured: 29, required: 30 },
          { kind: "precision", measured: 0.8, required: 0.9 },
        ],
      },
    });

    const real = await reconciled();
    const realRun = await call(ops, "/accuracy-runs", "POST", {
      json: c5File([real], {
        runId: "run-route-real",
        ruleLibraryVersion: version,
        ranAt: new Date().toISOString(),
      }),
    });
    const realRunId = (await body(realRun)).accuracyRunId as string;
    await makeStale(env, ops);
    const stale = await call(ops, "/promotions", "POST", {
      json: { checkId: CAL_01, accuracyRunId: realRunId },
    });
    expect(stale.status).toBe(401);
    const fresh = await signedIn(env, STAFF.ops);
    const applied = await call(fresh, "/promotions", "POST", {
      json: { checkId: CAL_01, accuracyRunId: realRunId },
    });
    expect(applied.status).toBe(201);
    const record = await body(applied);
    expect(record).toMatchObject({ state: "applied", checkId: CAL_01, realBillsInRun: 1 });
    const read = await call(admin, "/promotions/{promotionId}", "GET", {
      params: { promotionId: record.promotionId as string },
    });
    expect(await body(read)).toMatchObject({ state: "applied" });
    const list = await call(admin, "/promotions", "GET");
    expect(((await body(list)).promotions as unknown[]).length).toBe(1);
    const runs = await call(admin, "/accuracy-runs", "GET");
    expect(((await body(runs)).runs as unknown[]).length).toBe(2);
    const run = await call(admin, "/accuracy-runs/{runId}", "GET", {
      params: { runId: realRunId },
    });
    expect(await body(run)).toMatchObject({ realBills: 1, perCheck: expect.any(Array) });
    const dashboard = await call(admin, "/dashboard", "GET");
    expect(await body(dashboard)).toMatchObject({ state: "runs" });
  });

  it("refuses EXPORT_TOO_LARGE naming the size", async () => {
    const real = await reconciled();
    const { store } = env.container.testSetQuality.deps;
    await store.transaction("app", async (tx) => {
      const page = (await tx.billFiles(real))[0]!;
      for (let n = 100; n < 190; n += 1)
        await tx.insertBillFile({ ...page, pageNumber: n, sizeBytes: 25_000_000 });
      return ok(undefined);
    });
    const answer = await call(ops, "/exports", "POST", { json: { testBillIds: [real] } });
    expect(answer.status).toBe(422);
    const refused = await body(answer);
    expect(refused).toMatchObject({ code: "EXPORT_TOO_LARGE" });
    expect((refused.details as { sizeBytes: number }).sizeBytes).toBeGreaterThan(2 * 1024 ** 3);
  });

  it("builds and serves an export in parts: step-up, checkAccess lapse, an aborted part, NOT_FOUND after", async () => {
    const real = await reconciled();
    const unit = env.container.testSetQuality;
    // Make the first page large enough for two parts (synthetic bytes, row kept in step).
    const files = unit.deps.files as InMemoryObjectStore;
    const big = new Uint8Array(EXPORT_PART_BYTES + 10_000).fill(0x42);
    files.seed(billPageKey(real, 1, "png"), big);
    await unit.deps.store.transaction("app", async (tx) => {
      const all = (await tx.billFiles(real)).filter((f) => f.kind === "redacted");
      await tx.deleteBillFiles(real, "redacted");
      for (const f of all)
        await tx.insertBillFile(f.pageNumber === 1 ? { ...f, sizeBytes: big.byteLength } : f);
      return ok(undefined);
    });
    await makeStale(env, ops);
    expect((await call(ops, "/exports", "POST", { json: { testBillIds: [real] } })).status).toBe(
      401,
    );
    const fresh = await signedIn(env, STAFF.ops);
    const started = await call(fresh, "/exports", "POST", { json: { testBillIds: [real] } });
    expect(started.status).toBe(202);
    const exportId = (await body(started)).exportId as string;
    await unit.exportJob.runOnce();
    await unit.exportJob.idle();
    const state = await call(fresh, "/exports/{exportId}", "GET", { params: { exportId } });
    expect(await body(state)).toMatchObject({ state: "ready", partCount: 2, partsServed: [] });
    expect((await call(ops2, "/exports/{exportId}", "GET", { params: { exportId } })).status).toBe(
      404,
    );

    // An aborted part 1 records nothing (R-14).
    const aborted = await call(fresh, "/exports/{exportId}/parts/{n}", "GET", {
      params: { exportId, n: "1" },
    });
    expect(aborted.status).toBe(200);
    expect(aborted.headers.get("content-type")).toBe("application/x-tar");
    expect(aborted.headers.get("content-disposition")).toBe(
      'attachment; filename="test-set-export-part-001.tar"',
    );
    expectSecurityHeaders(aborted);
    await aborted.body?.cancel();
    expect(
      await body(await call(fresh, "/exports/{exportId}", "GET", { params: { exportId } })),
    ).toMatchObject({
      partsServed: [],
    });
    const one = await call(fresh, "/exports/{exportId}/parts/{n}", "GET", {
      params: { exportId, n: "1" },
    });
    expect((await one.arrayBuffer()).byteLength).toBe(EXPORT_PART_BYTES);
    expect(
      await body(await call(fresh, "/exports/{exportId}", "GET", { params: { exportId } })),
    ).toMatchObject({
      partsServed: [1],
    });

    // Part 2 is refused once the second factor is 10 minutes old, then served on a fresh one.
    await makeStale(env, fresh);
    const lapsed = await call(fresh, "/exports/{exportId}/parts/{n}", "GET", {
      params: { exportId, n: "2" },
    });
    expect(lapsed.status).toBe(401);
    expect(await body(lapsed)).toMatchObject({ code: "STEP_UP_REQUIRED" });
    const again = await signedIn(env, STAFF.ops);
    const two = await call(again, "/exports/{exportId}/parts/{n}", "GET", {
      params: { exportId, n: "2" },
    });
    expect(two.status).toBe(200);
    await two.arrayBuffer();
    const done = await call(again, "/exports/{exportId}", "GET", { params: { exportId } });
    expect(await body(done)).toMatchObject({ state: "downloaded", partsServed: [1, 2] });
    const after = await call(again, "/exports/{exportId}/parts/{n}", "GET", {
      params: { exportId, n: "1" },
    });
    expect(after.status).toBe(404);
    expect(files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
    // Only part 1 writes a download entry, each time it is asked for (the two sends and the
    // request after the download); part 2 writes none.
    expect(
      env.store
        .dumpLog()
        .filter((e) => e.action === "download")
        .map((e) => e.targetId),
    ).toEqual([exportId, exportId, exportId]);
  });
});
