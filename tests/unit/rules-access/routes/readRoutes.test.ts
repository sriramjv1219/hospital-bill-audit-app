// internal-ui change notes CN-IU4, CN-IU5 and CN-IU8 (rules-access reads for the internal pages):
// one change with its edits and before values, the catalogue entries, the labelling settings, and
// the `list` filter on the reference items. Through the process container and the in-process fake
// provider, as the other route tests. Synthetic data only.
import type { StaffAccount } from "@/units/rules-access/model/access";
import {
  SAMPLE_STAFF_ID,
  loadSampleLibrary,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { ceilingFix } from "../changes/changeHarness";
import { provenance } from "../helpers";
import { body, Browser, routeEnv, STAFF, type RouteEnv } from "./routeHarness";

let env: RouteEnv;

beforeEach(async () => {
  env = await routeEnv();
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
  if (!loaded.ok) throw new Error(`sample load failed: ${loaded.error.code}`);
});

afterEach(async () => {
  await env.cleanup();
});

const signedIn = async (subject: string) => {
  const browser = new Browser();
  const done = await browser.signIn(env.provider, subject);
  if (done.status !== 302) throw new Error(`sign-in answered ${done.status}`);
  return browser;
};

const abbreviationAdd = (key: string) => ({
  targetType: "reference-item" as const,
  targetKey: `abbreviation/${key}`,
  operation: "add" as const,
  after: {
    value: { expansion: `Synthetic expansion ${key}` },
    ...provenance({ owner: SAMPLE_STAFF_ID }),
  },
});

async function propose(browser: Browser, edits: unknown[]): Promise<string> {
  const proposed = await browser.send("/rules/reference-items", "POST", {
    json: { edits, why: "synthetic change", source: "SYNTHETIC - NOT REAL DATA" },
  });
  expect(proposed.status).toBe(202);
  return ((await body(proposed)) as { changeId: string }).changeId;
}

describe("GET /rules/changes/{changeId} (CN-IU4)", () => {
  it("answers the change as listed and each edit with the value and provenance it replaces", async () => {
    const admin = await signedIn(STAFF.admin);
    const changeId = await propose(admin, [ceilingFix(1, 180), abbreviationAdd("syn-a")]);
    const ops = await signedIn(STAFF.ops);
    const read = await ops.send("/rules/changes/{changeId}", "GET", { params: { changeId } });
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("no-store");
    const detail = (await body(read)) as {
      change: Record<string, unknown>;
      edits: Record<string, unknown>[];
      next?: string;
    };
    expect(detail.change).toMatchObject({
      changeId,
      status: "proposed",
      why: "synthetic change",
      source: "SYNTHETIC - NOT REAL DATA",
      editCount: 2,
    });
    expect(detail.next).toBeUndefined();
    const [replace, add] = detail.edits;
    expect(replace).toMatchObject({
      position: 0,
      operation: "replace",
      targetKey: "nppa-ceiling/nppa-paracetamol-500-tab",
      beforeRevision: 1,
      before: { revision: 1, ended: false, owner: SAMPLE_STAFF_ID },
      after: { value: { ceilingPaisePerUnit: 180 }, unit: "tablet" },
    });
    expect((replace.before as { value: unknown }).value).toBeDefined();
    expect(add).toMatchObject({ position: 1, operation: "add", targetKey: "abbreviation/syn-a" });
    expect(add.before).toBeUndefined();
  });

  it("pages the edits by position", async () => {
    const admin = await signedIn(STAFF.admin);
    const changeId = await propose(
      admin,
      ["syn-p1", "syn-p2", "syn-p3"].map((key) => abbreviationAdd(key)),
    );
    const first = await body(
      await admin.send("/rules/changes/{changeId}", "GET", {
        params: { changeId },
        query: "?limit=2",
      }),
    );
    expect((first.edits as { position: number }[]).map((e) => e.position)).toEqual([0, 1]);
    expect(first.next).toBe("1");
    const second = await body(
      await admin.send("/rules/changes/{changeId}", "GET", {
        params: { changeId },
        query: `?after=${first.next as string}&limit=2`,
      }),
    );
    expect((second.edits as { position: number }[]).map((e) => e.position)).toEqual([2]);
    expect(second.next).toBeUndefined();
  });

  it("answers 404 NOT_FOUND for an unknown change and 422 for a malformed one", async () => {
    const ops = await signedIn(STAFF.ops);
    const unknown = await ops.send("/rules/changes/{changeId}", "GET", {
      params: { changeId: "chg_AAAAAAAAAAAAAAAAAAAAAA" },
    });
    expect(unknown.status).toBe(404);
    expect(await body(unknown)).toMatchObject({ code: "NOT_FOUND" });
    const malformed = await ops.send("/rules/changes/{changeId}", "GET", {
      params: { changeId: "not-a-change" },
    });
    expect(malformed.status).toBe(422);
    const badCursor = await ops.send("/rules/changes/{changeId}", "GET", {
      params: { changeId: "chg_AAAAAAAAAAAAAAAAAAAAAA" },
      query: "?after=-1",
    });
    expect(badCursor.status).toBe(422);
  });

  it("refuses support with 403 ROLE_DENIED and a signed-out request with 401", async () => {
    const support = await signedIn(STAFF.support);
    const refused = await support.send("/rules/changes/{changeId}", "GET", {
      params: { changeId: "chg_AAAAAAAAAAAAAAAAAAAAAA" },
    });
    expect(refused.status).toBe(403);
    expect(await body(refused)).toMatchObject({ code: "ROLE_DENIED" });
    const anonymous = await new Browser().send("/rules/changes/{changeId}", "GET", {
      params: { changeId: "chg_AAAAAAAAAAAAAAAAAAAAAA" },
    });
    expect(anonymous.status).toBe(401);
  });
});

describe("GET /rules/reference-items?list= (CN-IU8)", () => {
  it("shows only the named list's items", async () => {
    const admin = await signedIn(STAFF.admin);
    const listed = await body(
      await admin.send("/rules/reference-items", "GET", { query: "?list=nppa-ceiling" }),
    );
    const keys = (listed.rows as { itemKey: string }[]).map((r) => r.itemKey);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((k) => k.startsWith("nppa-ceiling/"))).toBe(true);
    const all = await body(await admin.send("/rules/reference-items", "GET"));
    expect((all.rows as unknown[]).length).toBeGreaterThan(keys.length);
  });

  it("answers 422 VALIDATION_FAILED for an unknown list", async () => {
    const admin = await signedIn(STAFF.admin);
    const refused = await admin.send("/rules/reference-items", "GET", { query: "?list=no-such" });
    expect(refused.status).toBe(422);
    expect(await body(refused)).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("refuses an unknown list at the operation too", async () => {
    const answer = await env.container.rulesAccess.listItems({
      staffId: SAMPLE_STAFF_ID,
      list: "no-such" as never,
    });
    expect(answer).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });
});

describe("GET /rules/catalogue-entries and /rules/labelling-settings (CN-IU5)", () => {
  it("lists catalogue entries with value, provenance and revision for a domain admin", async () => {
    const admin = await signedIn(STAFF.admin);
    const listed = await admin.send("/rules/catalogue-entries", "GET", { query: "?limit=2" });
    expect(listed.status).toBe(200);
    const page = await body(listed);
    const rows = page.rows as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(2);
    expect(rows[0]).toMatchObject({
      itemType: "catalogue-entry",
      revision: expect.any(Number),
      source: expect.any(String),
      owner: expect.any(String),
      value: expect.any(Object),
    });
  });

  it("answers the labelling settings in force for a domain admin", async () => {
    const admin = await signedIn(STAFF.admin);
    const read = await admin.send("/rules/labelling-settings", "GET");
    expect(read.status).toBe(200);
    expect(await body(read)).toMatchObject({
      itemType: "labelling-settings",
      itemKey: "settings",
      revision: expect.any(Number),
      value: { medicalNecessityIsComplex: expect.any(Boolean) },
    });
  });

  it("refuses ops both reads (the role of the matching write is domain admin)", async () => {
    const ops = await signedIn(STAFF.ops);
    expect((await ops.send("/rules/catalogue-entries", "GET")).status).toBe(403);
    expect((await ops.send("/rules/labelling-settings", "GET")).status).toBe(403);
  });

  it("answers NOT_FOUND when the labelling settings were never set", async () => {
    const fresh = await routeEnv();
    try {
      const browser = new Browser();
      await browser.signIn(fresh.provider, STAFF.admin);
      const read = await browser.send("/rules/labelling-settings", "GET");
      expect(read.status).toBe(404);
      expect(await body(read)).toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await fresh.cleanup();
    }
  });
});

describe("the access-log entries of the new reads (CN-IU4, CN-IU5; authorize)", () => {
  const entriesAfter = (count: number) => env.store.dumpLog().slice(count);

  it("logs one allowed read of a change, naming the change, before answering", async () => {
    const admin = await signedIn(STAFF.admin);
    const changeId = await propose(admin, [abbreviationAdd("syn-log")]);
    const before = env.store.dumpLog().length;
    expect(
      (await admin.send("/rules/changes/{changeId}", "GET", { params: { changeId } })).status,
    ).toBe(200);
    expect(entriesAfter(before)).toEqual([
      expect.objectContaining({
        action: "read",
        targetType: "other",
        targetId: changeId,
        outcome: "allowed",
        channel: "web",
      }),
    ]);
  });

  it("logs a role-denied entry when a support member is refused a change", async () => {
    const before = env.store.dumpLog().length;
    const accounts = await env.container.rulesAccess.access.store.listAccounts({ limit: 50 });
    if (!accounts.ok) throw new Error("accounts");
    const supportId = accounts.value.rows.find((a) => a.roles.includes("support"))!.staffId;
    const refused = await env.container.rulesAccess.readChange({
      staffId: supportId,
      changeId: "chg_AAAAAAAAAAAAAAAAAAAAAA" as never,
    });
    expect(refused).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect(entriesAfter(before)).toEqual([
      expect.objectContaining({
        staffId: supportId,
        action: "role-denied",
        targetType: "other",
        targetId: "chg_AAAAAAAAAAAAAAAAAAAAAA",
        outcome: "denied",
      }),
    ]);
  });

  it("logs a list entry for the catalogue and a read entry for the labelling settings", async () => {
    const admin = await signedIn(STAFF.admin);
    const before = env.store.dumpLog().length;
    await admin.send("/rules/catalogue-entries", "GET");
    await admin.send("/rules/labelling-settings", "GET");
    expect(entriesAfter(before)).toEqual([
      expect.objectContaining({ action: "list", targetType: "other", outcome: "allowed" }),
      expect.objectContaining({ action: "read", targetType: "other", outcome: "allowed" }),
    ]);
  });

  it("logs role-denied entries when ops is refused the domain-admin reads", async () => {
    const ops = await signedIn(STAFF.ops);
    const before = env.store.dumpLog().length;
    expect((await ops.send("/rules/catalogue-entries", "GET")).status).toBe(403);
    expect((await ops.send("/rules/labelling-settings", "GET")).status).toBe(403);
    expect(
      entriesAfter(before).filter((e) => e.action === "role-denied" && e.outcome === "denied"),
    ).toHaveLength(2);
  });

  it("refuses the read and answers nothing when its entry cannot be written (BR11.2)", async () => {
    const admin = await signedIn(STAFF.admin);
    env.store.down = true;
    try {
      const refused = await admin.send("/rules/labelling-settings", "GET");
      expect(refused.status).toBe(503);
    } finally {
      env.store.down = false;
    }
  });

  it("writes no entry for the reference-item list filter, like the other library lists", async () => {
    const admin = await signedIn(STAFF.admin);
    const before = env.store.dumpLog().length;
    await admin.send("/rules/reference-items", "GET", { query: "?list=gst-rate" });
    expect(entriesAfter(before)).toEqual([]);
  });
});
