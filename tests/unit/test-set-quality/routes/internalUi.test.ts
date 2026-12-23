// The test-set routes internal-ui adds (internal-ui code-generation Step 11; CN-IU2, CN-IU3, CN-IU7;
// NFR8.3): the labelling and labels reads in the label envelope's shape, the label-draft route's
// states, and the test-bill list filters. In-process, with the process container and the fake
// provider; synthetic data only.
import type { StaffId, TestBillId } from "@/contracts/types/ids";
import { LABEL_DRAFT_MAX_BYTES } from "@/contracts/server/schemas/operations";
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";
import {
  body,
  Browser,
  FOREIGN,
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
  readonly params?: Record<string, string>;
  readonly query?: string;
}

async function call(browser: Browser | undefined, path: string, method: string, o: Send = {}) {
  const handler = TEST_SET_ROUTES[path]?.[method];
  if (!handler) throw new Error(`no route ${method} ${path}`);
  const headers = new Headers();
  const origin = o.origin === undefined ? (method === "GET" ? null : SITE) : o.origin;
  if (origin) headers.set("Origin", origin);
  const cookie = browser?.cookieHeader();
  if (cookie) headers.set("Cookie", cookie);
  let payload: BodyInit | undefined;
  if (o.json !== undefined) {
    payload = JSON.stringify(o.json);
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

async function staffIdOf(env: RouteEnv, browser: Browser): Promise<StaffId> {
  const active = await env.container.rulesAccess.access.session(browser.jar.get("hbc_staff"));
  if (!active.ok) throw new Error("no session");
  return active.value.account.staffId;
}

const DRAFT_PATH = "/test-bills/{testBillId}/label-draft";
const DRAFT = { labelledBill: { caseType: "made-up" }, pageLines: [], issueLabels: [] };
const BILL = "tbl_ROUTEBILLAAAAAAAAAAAAA";

/** The new routes with a request that reaches the unit. */
const NEW_ROUTES: readonly [string, string, Send][] = [
  ["/test-bills/{testBillId}/labelling", "GET", { params: { testBillId: BILL } }],
  ["/test-bills/{testBillId}/labels", "GET", { params: { testBillId: BILL } }],
  [DRAFT_PATH, "GET", { params: { testBillId: BILL } }],
  [DRAFT_PATH, "PUT", { params: { testBillId: BILL }, json: { revision: 0, draft: DRAFT } }],
  [DRAFT_PATH, "DELETE", { params: { testBillId: BILL } }],
];

interface World {
  readonly env: RouteEnv;
  readonly ops: Browser;
  readonly ops2: Browser;
  readonly admin: Browser;
  readonly testBillId: string;
}

/** A consented bill in the set, made through the routes: registered and redacted by ops, checked by ops2. */
async function world(): Promise<World> {
  const env = await routeEnv();
  const ops = await signedIn(env, STAFF.ops);
  const ops2 = await signedIn(env, STAFF.ops2);
  const admin = await signedIn(env, STAFF.admin);
  const decided = await env.container.testSetQuality.recordTestSetupDecision(
    await staffIdOf(env, ops),
  );
  if (!decided.ok) throw new Error("decision");
  const registered = await call(ops, "/test-bills", "POST", {
    json: { source: "consented", consent: newConsent(), coverage: COVERAGE },
  });
  const testBillId = (await body(registered)).testBillId as string;
  const png = fixture("pages/page-01.png");
  for (const page of pagesOf(0)) {
    const opened = await call(ops, "/test-bills/{testBillId}/uploads", "POST", {
      params: { testBillId },
      json: { pageNumber: page, format: "png", totalBytes: png.byteLength, chunkCount: 1 },
    });
    const uploadId = (await body(opened)).uploadId as string;
    const handler = TEST_SET_ROUTES["/test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}"]!.PUT!;
    const put = await handler(
      new Request(`${SITE}/internal/api/test-bills/${testBillId}/uploads/${uploadId}/chunks/1`, {
        method: "PUT",
        headers: {
          Origin: SITE,
          Cookie: ops.cookieHeader() ?? "",
          "Content-Type": "application/octet-stream",
        },
        body: png as BodyInit,
      }),
      { params: Promise.resolve({ testBillId, uploadId, n: "1" }) },
    );
    if (put.status !== 204) throw new Error(`chunk ${put.status}`);
    await call(ops, "/test-bills/{testBillId}/uploads/{uploadId}/complete", "POST", {
      params: { testBillId, uploadId },
    });
  }
  const checked = await call(ops2, "/test-bills/{testBillId}/identifier-check", "POST", {
    params: { testBillId },
    json: { outcome: "no-identifier" },
  });
  if (checked.status !== 200) throw new Error(`check ${checked.status}`);
  return { env, ops, ops2, admin, testBillId };
}

const submit = (w: World, who: Browser) =>
  call(who, "/test-bills/{testBillId}/labels", "POST", {
    params: { testBillId: w.testBillId },
    json: { labels: envelopeFor(w.testBillId as TestBillId) },
  });

const putDraft = (w: World, who: Browser, json: unknown) =>
  call(who, DRAFT_PATH, "PUT", { params: { testBillId: w.testBillId }, json });

describe("internal-ui test-set routes: the boundary's checks", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => env.cleanup());

  it.each(NEW_ROUTES.filter(([, m]) => m !== "GET"))(
    "%s %s answers 403 ORIGIN_REJECTED from a foreign Origin",
    async (path, method, send) => {
      const ops = await signedIn(env, STAFF.ops);
      const answer = await call(ops, path, method, { ...send, origin: FOREIGN });
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ORIGIN_REJECTED" });
      expect(answer.headers.get("cache-control")).toBe("no-store");
    },
  );

  it.each(NEW_ROUTES)("%s %s answers 401 with no session", async (path, method, send) => {
    const answer = await call(undefined, path, method, send);
    expect(answer.status).toBe(401);
  });

  it.each(NEW_ROUTES)(
    "%s %s answers 403 ROLE_DENIED for support, with one role-denied entry",
    async (path, method, send) => {
      const support = await signedIn(env, STAFF.support);
      const before = env.store.dumpLog().length;
      const answer = await call(support, path, method, send);
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ROLE_DENIED" });
      expect(
        env.store
          .dumpLog()
          .slice(before)
          .map((e) => e.action),
      ).toEqual(["role-denied"]);
    },
  );
});

describe("the label-draft route (CN-IU3; NFR8.3)", () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => w.env.cleanup());

  it("reads revision 0, creates with revision 0, refuses a second first save, saves over the revision read", async () => {
    const params = { testBillId: w.testBillId };
    const empty = await call(w.ops, DRAFT_PATH, "GET", { params });
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("no-store");
    expect(await body(empty)).toEqual({ revision: 0 });
    const first = await putDraft(w, w.ops, { revision: 0, draft: DRAFT });
    expect(first.status).toBe(200);
    expect(await body(first)).toMatchObject({ revision: 1, savedAt: expect.any(String) });
    const tab2 = await putDraft(w, w.ops, { revision: 0, draft: DRAFT });
    expect(tab2.status).toBe(409);
    expect(await body(tab2)).toMatchObject({ code: "DRAFT_STALE" });
    const next = await putDraft(w, w.ops, { revision: 1, draft: { labelledBill: { a: "b" } } });
    expect(await body(next)).toMatchObject({ revision: 2 });
    const read = await call(w.ops, DRAFT_PATH, "GET", { params });
    expect(await body(read)).toMatchObject({ revision: 2, draft: { labelledBill: { a: "b" } } });
  });

  it("answers 413 DRAFT_TOO_LARGE over 2 MiB, and 422 from the boundary over 4 MiB", async () => {
    const big = { labelledBill: { note: "x".repeat(LABEL_DRAFT_MAX_BYTES) } };
    const tooLarge = await putDraft(w, w.ops, { revision: 0, draft: big });
    expect(tooLarge.status).toBe(413);
    expect(await body(tooLarge)).toMatchObject({ code: "DRAFT_TOO_LARGE" });
    const huge = { labelledBill: { note: "x".repeat(4_200_000) } };
    const refused = await putDraft(w, w.ops, { revision: 0, draft: huge });
    expect(refused.status).toBe(422);
  });

  it("refuses a body that sets the route's own fields, or an unlisted field", async () => {
    const own = await putDraft(w, w.ops, {
      revision: 0,
      draft: DRAFT,
      staffSessionId: "sts_SOMEONEELSEAAAAAAAAAAA",
    });
    expect(await body(own)).toMatchObject({ code: "UNLISTED_FIELD" });
    const extra = await putDraft(w, w.ops, { revision: 0, draft: DRAFT, extra: 1 });
    expect(await body(extra)).toMatchObject({ code: "UNLISTED_FIELD" });
  });

  it("is the author's only, discards with 204, and writes one entry per staff session", async () => {
    const params = { testBillId: w.testBillId };
    const before = w.env.store.dumpLog().length;
    for (let n = 0; n < 5; n += 1) {
      expect((await putDraft(w, w.ops, { revision: n, draft: DRAFT })).status).toBe(200);
    }
    const saves = w.env.store
      .dumpLog()
      .slice(before)
      .filter((e) => e.targetType === "label" && e.action === "write");
    expect(saves).toHaveLength(1);
    const other = await call(w.admin, DRAFT_PATH, "GET", { params });
    expect(await body(other)).toEqual({ revision: 0 });
    const gone = await call(w.ops, DRAFT_PATH, "DELETE", { params });
    expect(gone.status).toBe(204);
    expect(await body(await call(w.ops, DRAFT_PATH, "GET", { params }))).toEqual({ revision: 0 });
  });

  it("answers 409 LABELS_COMPLETE once both labels are in, and no draft is left", async () => {
    await putDraft(w, w.ops, { revision: 0, draft: DRAFT });
    expect((await submit(w, w.ops)).status).toBe(201);
    await putDraft(w, w.admin, { revision: 0, draft: DRAFT });
    expect((await submit(w, w.admin)).status).toBe(201);
    const late = await putDraft(w, w.ops, { revision: 0, draft: DRAFT });
    expect(late.status).toBe(409);
    expect(await body(late)).toMatchObject({ code: "LABELS_COMPLETE" });
  });

  it("answers 404 NOT_FOUND once the bill is withdrawn", async () => {
    await putDraft(w, w.ops, { revision: 0, draft: DRAFT });
    const withdrawn = await call(w.ops, "/test-bills/{testBillId}/withdrawal", "POST", {
      params: { testBillId: w.testBillId },
      json: {},
    });
    expect(withdrawn.status).toBe(202);
    const after = await putDraft(w, w.ops, { revision: 1, draft: DRAFT });
    expect(after.status).toBe(404);
  });
});

describe("the labelling and labels reads (CN-IU2; NFR8.3 (3))", () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => w.env.cleanup());

  it("answers the own label as the submitted envelope, with no lineId anywhere", async () => {
    const params = { testBillId: w.testBillId };
    const none = await body(
      await call(w.ops, "/test-bills/{testBillId}/labelling", "GET", { params }),
    );
    expect(none).toMatchObject({ testBillId: w.testBillId, otherSubmitted: false });
    expect(none.ownLabel).toBeUndefined();
    expect((await submit(w, w.ops)).status).toBe(201);
    const answer = await call(w.ops, "/test-bills/{testBillId}/labelling", "GET", { params });
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const text = await answer.text();
    expect(text).not.toMatch(/lin_|lineId/);
    const read = JSON.parse(text) as { ownLabel: { label: unknown; frozen: boolean } };
    const sent = envelopeFor(w.testBillId as TestBillId);
    expect(read.ownLabel.frozen).toBe(false);
    expect(read.ownLabel.label).toMatchObject({
      schemaVersion: 1,
      pageLines: sent.pageLines,
    });
    const other = await body(
      await call(w.admin, "/test-bills/{testBillId}/labelling", "GET", { params }),
    );
    expect(other).toMatchObject({ otherSubmitted: true });
    expect(other.ownLabel).toBeUndefined();
  });

  it("answers only the caller's own label until both exist, then both, never with a lineId", async () => {
    const params = { testBillId: w.testBillId };
    await submit(w, w.ops);
    const own = await body(await call(w.ops, "/test-bills/{testBillId}/labels", "GET", { params }));
    expect((own.labels as unknown[]).length).toBe(1);
    const admin = await body(
      await call(w.admin, "/test-bills/{testBillId}/labels", "GET", { params }),
    );
    expect(admin.labels).toEqual([]);
    await submit(w, w.admin);
    const both = await call(w.ops, "/test-bills/{testBillId}/labels", "GET", { params });
    const text = await both.text();
    expect(text).not.toMatch(/lin_|lineId/);
    const parsed = JSON.parse(text) as { labels: { frozen: boolean }[] };
    expect(parsed.labels.map((l) => l.frozen)).toEqual([true, true]);
  });
});

describe("the test-bill list filters (CN-IU7)", () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
    const synthetic = await call(w.ops, "/test-bills", "POST", {
      json: { source: "synthetic", ...syntheticBill(0) },
    });
    if (synthetic.status !== 201) throw new Error(`synthetic ${synthetic.status}`);
  });
  afterEach(async () => w.env.cleanup());

  const list = async (who: Browser, query: string) => {
    const answer = await call(who, "/test-bills", "GET", { query });
    return { status: answer.status, json: await body(answer) };
  };
  const ids = (json: Record<string, unknown>) =>
    (json.rows as { testBillId: string }[]).map((r) => r.testBillId);

  it("filters the labelling queue: in-set, real only, own label missing", async () => {
    const queue = "?state=in-set&realOnly=true&ownLabel=missing";
    expect(ids((await list(w.ops, queue)).json)).toEqual([w.testBillId]);
    await submit(w, w.ops);
    expect(ids((await list(w.ops, queue)).json)).toEqual([]);
    expect(ids((await list(w.admin, queue)).json)).toEqual([w.testBillId]);
    expect(ids((await list(w.ops, "?ownLabel=submitted")).json)).toEqual([w.testBillId]);
  });

  it("carries each row's labelling status for the caller, never the other labeller", async () => {
    await submit(w, w.ops);
    const rows = (await list(w.admin, "?realOnly=true")).json.rows as Record<string, unknown>[];
    expect(rows).toEqual([
      expect.objectContaining({
        testBillId: w.testBillId,
        labelling: { ownSubmitted: false, otherSubmitted: true },
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain("labeller");
  });

  it("filters by source and state, and realOnly with synthetic finds nothing", async () => {
    expect((await list(w.ops, "?source=synthetic")).json.rows).toHaveLength(1);
    expect(ids((await list(w.ops, "?source=consented")).json)).toEqual([w.testBillId]);
    expect((await list(w.ops, "?source=synthetic&realOnly=true")).json.rows).toEqual([]);
    expect((await list(w.ops, "?state=withdrawn")).json.rows).toEqual([]);
    expect((await list(w.ops, "")).json.rows).toHaveLength(2);
  });

  it("refuses an unknown filter value or field with 422, and logs one list entry a call", async () => {
    expect((await list(w.ops, "?state=lost")).status).toBe(422);
    expect((await list(w.ops, "?realOnly=yes")).status).toBe(422);
    expect((await list(w.ops, "?colour=red")).status).toBe(422);
    const before = w.env.store.dumpLog().length;
    await list(w.ops, "?state=in-set&realOnly=true&ownLabel=missing");
    expect(
      w.env.store
        .dumpLog()
        .slice(before)
        .map((e) => [e.action, e.targetType]),
    ).toEqual([["list", "test-bill"]]);
  });
});
