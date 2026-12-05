// Step 26 (API layer, Bolt 13): the rule-library C2 routes in process, through the process container
// and the in-process fake provider (contract-summary.md C2, CN-14, CN-16; D-CD8; NFR7.6; BR2 to BR4,
// BR10; NFR8.3). The journey: a domain admin proposes, ops approves, and the next pin carries the new
// value. Synthetic data only: every account, subject, name and price is invented.
import type { StaffAccount } from "@/units/rules-access/model/access";
import {
  SAMPLE_STAFF_ID,
  loadSampleLibrary,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { ceilingFix } from "../changes/changeHarness";
import { body, Browser, FOREIGN, makeStale, routeEnv, STAFF, type RouteEnv } from "./routeHarness";

let env: RouteEnv;

beforeEach(async () => {
  env = await routeEnv();
  // The sample library's owner and loader, as the builder's first-account command would add it.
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

const reason = "SYNTHETIC - NOT REAL DATA: correcting a test value";
const proposalBody = (paise: number, before = 1) => ({
  edits: [ceilingFix(before, paise)],
  why: "synthetic correction",
  source: "SYNTHETIC - NOT REAL DATA",
});

async function pinnedCeiling(): Promise<number | undefined> {
  const pinned = await env.container.rulesAccess.pinSnapshot();
  if (!pinned.ok) return undefined;
  const match = JSON.stringify(pinned.value.snapshot).match(
    /"nppa-paracetamol-500-tab":\{"ceilingPaisePerUnit":(\d+)/,
  );
  return match ? Number(match[1]) : undefined;
}

describe("the in-process journey: propose, approve, pin (W2, W3; US8.1, US8.2)", () => {
  it("a domain admin proposes a reference-item change, ops approves it, and the next pin carries it", async () => {
    const admin = await signedIn(STAFF.admin);
    const ops = await signedIn(STAFF.ops);
    const before = await pinnedCeiling();
    expect(before).toBeDefined();

    const proposed = await admin.send("/rules/reference-items", "POST", {
      json: proposalBody(170),
    });
    expect(proposed.status).toBe(202);
    const { changeId } = (await body(proposed)) as { changeId: string };
    expect(changeId).toMatch(/^chg_/);

    const listed = await body(await ops.send("/rules/changes", "GET", { query: "?limit=1" }));
    expect((listed.rows as Record<string, unknown>[])[0]).toMatchObject({
      changeId,
      status: "proposed",
      why: "synthetic correction",
    });
    expect(await pinnedCeiling()).toBe(before);

    const approved = await ops.send("/rules/changes/{changeId}/approve", "POST", {
      params: { changeId },
      json: {},
    });
    expect(approved.status).toBe(200);
    expect(await body(approved)).toEqual({
      ruleLibraryVersion: expect.stringMatching(/^\d+\.\d{4}-\d{2}-\d{2}$/),
    });
    expect(await pinnedCeiling()).toBe(170);

    // Every library write was logged before it happened, on the web channel (BR11.2).
    const writes = env.store.dumpLog().filter((e) => e.action === "write");
    expect(writes.length).toBeGreaterThanOrEqual(2);
    expect(writes.at(-1)).toMatchObject({ targetId: changeId, channel: "web" });
  });

  it("asks a self-approver for a reason, then approves and marks it self-approved (BR3.3)", async () => {
    const admin = await signedIn(STAFF.admin);
    const proposed = await body(
      await admin.send("/rules/reference-items", "POST", { json: proposalBody(175) }),
    );
    const params = { changeId: proposed.changeId as string };
    const bare = await admin.send("/rules/changes/{changeId}/approve", "POST", {
      params,
      json: {},
    });
    expect(bare.status).toBe(422);
    const done = await admin.send("/rules/changes/{changeId}/approve", "POST", {
      params,
      json: { selfApprovalReason: reason },
    });
    expect(done.status).toBe(200);
    const listed = await body(await admin.send("/rules/changes", "GET", { query: "?limit=1" }));
    expect((listed.rows as Record<string, unknown>[])[0]).toMatchObject({
      status: "approved",
      selfApproved: true,
    });
    expect(await pinnedCeiling()).toBe(175);
  });

  it("asks for a step-up before an approval once the second factor is stale (NFR7.5)", async () => {
    const admin = await signedIn(STAFF.admin);
    const ops = await signedIn(STAFF.ops);
    const proposed = await body(
      await admin.send("/rules/reference-items", "POST", { json: proposalBody(171) }),
    );
    await makeStale(env, ops);
    const stale = await ops.send("/rules/changes/{changeId}/approve", "POST", {
      params: { changeId: proposed.changeId as string },
      json: {},
    });
    expect(stale.status).toBe(401);
    expect(await body(stale)).toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(stale.headers.get("link")).toBe('</internal/api/auth/step-up>; rel="step-up"');
  });

  it("lists the failing edits of a refused change set, and refuses more than 2,000 edits outright (BR2.3)", async () => {
    const admin = await signedIn(STAFF.admin);
    const stale = await admin.send("/rules/reference-items", "POST", {
      json: proposalBody(172, 99),
    });
    expect(stale.status).toBe(422);
    const refused = await body(stale);
    expect(refused).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(refused.problems).toEqual([
      expect.objectContaining({ position: 0, key: "nppa-ceiling/nppa-paracetamol-500-tab" }),
    ]);

    const many = await admin.send("/rules/reference-items", "POST", {
      json: { ...proposalBody(172), edits: Array(2001).fill(ceilingFix(1, 172)) },
    });
    expect(many.status).toBe(422);
    expect((await body(many)).problems).toBeUndefined();
  });

  it("reads a change-set body over 64 KiB, and refuses one over 4 MiB unread (NFR7.7)", async () => {
    const admin = await signedIn(STAFF.admin);
    const large = await admin.send("/rules/reference-items", "POST", {
      json: { ...proposalBody(172), edits: Array(400).fill(ceilingFix(1, 172)) },
    });
    // Read and checked: 400 edits of one item are refused as duplicates, listed by position.
    expect(large.status).toBe(422);
    expect(((await body(large)).problems as unknown[]).length).toBeGreaterThan(0);
    const huge = await admin.send("/rules/reference-items", "POST", {
      raw: JSON.stringify({ ...proposalBody(172), why: "x".repeat(4_200_000) }),
    });
    expect(huge.status).toBe(422);
    expect((await body(huge)).problems).toBeUndefined();
  });

  it("refuses an edit of another kind on a kind-specific route (FR14.2)", async () => {
    const admin = await signedIn(STAFF.admin);
    for (const path of ["/rules/catalogue-entries", "/rules/labelling-settings"] as const) {
      const answer = await admin.send(path, path.endsWith("settings") ? "PUT" : "POST", {
        json: proposalBody(172),
      });
      expect(answer.status).toBe(422);
    }
  });

  it("lets ops propose a check edit through /rules/changes and refuses a domain admin the same edit (BR10.2)", async () => {
    const ops = await signedIn(STAFF.ops);
    const admin = await signedIn(STAFF.admin);
    const checkEdit = {
      edits: [
        {
          targetType: "check",
          targetKey: "chk_cal-01",
          operation: "replace",
          beforeRevision: 1,
          after: {
            state: "off",
            thresholds: {},
            source: "SYNTHETIC - NOT REAL DATA",
            effectiveFrom: "2026-01-01",
            owner: SAMPLE_STAFF_ID,
            reviewDate: "2027-01-01",
          },
        },
      ],
      why: "synthetic pause",
      source: "SYNTHETIC - NOT REAL DATA",
    };
    const byAdmin = await admin.send("/rules/changes", "POST", { json: checkEdit });
    expect(byAdmin.status).toBe(403);
    expect(await body(byAdmin)).toMatchObject({ code: "ROLE_DENIED" });
    const byOps = await ops.send("/rules/changes", "POST", { json: checkEdit });
    expect(byOps.status).toBe(202);
  });

  it("withdraws a pending change for its proposer, once", async () => {
    const admin = await signedIn(STAFF.admin);
    const proposed = await body(
      await admin.send("/rules/changes", "POST", { json: proposalBody(173) }),
    );
    const params = { changeId: proposed.changeId as string };
    const withdrawn = await admin.send("/rules/changes/{changeId}/withdraw", "POST", { params });
    expect(withdrawn.status).toBe(204);
    const again = await admin.send("/rules/changes/{changeId}/withdraw", "POST", { params });
    expect(again.status).toBeGreaterThanOrEqual(400);
    const malformed = await admin.send("/rules/changes/{changeId}/withdraw", "POST", {
      params: { changeId: "not-a-change" },
    });
    expect(malformed.status).toBe(422);
  });
});

describe("switch now, the declaration sync and the snapshot export (BR4.2 to BR4.6; BR5.9)", () => {
  it("switches a check off with a reason and answers 200 with the new version; live is refused here", async () => {
    const ops = await signedIn(STAFF.ops);
    const params = { checkId: "chk_cal-01" };
    const switched = await ops.send("/rules/checks/{checkId}/state", "PUT", {
      params,
      json: { state: "off", reason },
    });
    expect(switched.status).toBe(200);
    expect(await body(switched)).toEqual({
      ruleLibraryVersion: expect.stringMatching(/^\d+\.\d{4}-\d{2}-\d{2}$/),
    });
    const live = await ops.send("/rules/checks/{checkId}/state", "PUT", {
      params,
      json: { state: "live", reason },
    });
    expect(live.status).toBe(422);
    const noReason = await ops.send("/rules/checks/{checkId}/state", "PUT", {
      params,
      json: { state: "shadow" },
    });
    expect(noReason.status).toBe(422);
    const unknown = await ops.send("/rules/checks/{checkId}/state", "PUT", {
      params: { checkId: "chk_not-declared" },
      json: { state: "off", reason },
    });
    expect(unknown.status).toBe(404);
    const checks = await body(await ops.send("/rules/checks", "GET", { query: "?limit=200" }));
    const row = (checks.rows as Record<string, unknown>[]).find(
      (r) => JSON.stringify(r).includes("chk_cal-01") && JSON.stringify(r).includes('"off"'),
    );
    expect(row).toBeDefined();
  });

  it("runs the declaration sync, which finds nothing to change after the launch load", async () => {
    const ops = await signedIn(STAFF.ops);
    const synced = await ops.send("/rules/declaration-sync", "POST");
    expect(synced.status).toBe(200);
    expect(await body(synced)).toEqual({ added: 0, retired: 0, revived: 0 });
  });

  it("downloads the snapshot file as an attachment, never cached", async () => {
    const ops = await signedIn(STAFF.ops);
    const file = await ops.send("/rules/snapshot-export", "GET");
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toContain("attachment");
    expect(file.headers.get("cache-control")).toBe("no-store");
    const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
    expect(parsed).toMatchObject({ schemaVersion: 1, checksum: expect.any(String) });
  });

  it("lists checks, reference items and overdue items a page at a time, and refuses unknown fields", async () => {
    const admin = await signedIn(STAFF.admin);
    for (const path of ["/rules/checks", "/rules/reference-items", "/rules/overdue"] as const) {
      const listed = await admin.send(path, "GET", { query: "?limit=2" });
      expect(listed.status).toBe(200);
      const page = await body(listed);
      expect(Array.isArray(page.rows)).toBe(true);
      expect((page.rows as unknown[]).length).toBeLessThanOrEqual(2);
      expect((await admin.send(path, "GET", { query: "?colour=red" })).status).toBe(422);
    }
  });
});

describe("anonymising an account through its route (NFR8.3)", () => {
  it("anonymises a deactivated account, shown with the placeholder, and refuses an active one", async () => {
    const ops = await signedIn(STAFF.ops);
    const accounts = await body(await ops.send("/accounts", "GET", { query: "?limit=200" }));
    const rows = accounts.rows as { accountId: string; displayName: string }[];
    const retired = rows.find((r) => r.displayName === "Synthetic Route Retired");
    const support = rows.find((r) => r.displayName === "Synthetic Route Support");
    if (!retired || !support) throw new Error("accounts not listed");
    const done = await ops.send("/accounts/anonymise", "POST", {
      json: { accountId: retired.accountId },
    });
    expect(done.status).toBe(204);
    const after = await body(await ops.send("/accounts", "GET", { query: "?limit=200" }));
    expect(JSON.stringify(after)).not.toContain("Synthetic Route Retired");
    expect(JSON.stringify(after)).toContain(`former-${retired.accountId}`);
    const active = await ops.send("/accounts/anonymise", "POST", {
      json: { accountId: support.accountId },
    });
    expect(active.status).toBe(422);
  });
});

/** Every Bolt 13 route with a body that passes its schema, and who may use it at the route. */
const BOLT_13_ROUTES: readonly {
  path: string;
  method: "GET" | "POST" | "PUT";
  roles: readonly ("ops" | "admin")[];
  params?: Record<string, string>;
  json?: unknown;
}[] = [
  { path: "/rules/checks", method: "GET", roles: ["ops", "admin"] },
  { path: "/rules/reference-items", method: "GET", roles: ["ops", "admin"] },
  { path: "/rules/overdue", method: "GET", roles: ["ops", "admin"] },
  { path: "/rules/changes", method: "GET", roles: ["ops", "admin"] },
  // Both library roles pass the route; the unit then decides by what the edits touch (a
  // reference-item edit needs a domain admin), tested below.
  {
    path: "/rules/changes",
    method: "POST",
    roles: ["admin"],
    json: proposalBody(170),
  },
  {
    path: "/rules/reference-items",
    method: "POST",
    roles: ["admin"],
    json: proposalBody(170),
  },
  {
    path: "/rules/catalogue-entries",
    method: "POST",
    roles: ["admin"],
    json: proposalBody(170),
  },
  {
    path: "/rules/labelling-settings",
    method: "PUT",
    roles: ["admin"],
    json: proposalBody(170),
  },
  {
    path: "/rules/changes/{changeId}/approve",
    method: "POST",
    roles: ["ops", "admin"],
    params: { changeId: "chg_SyntheticUnknownChg001" },
    json: {},
  },
  {
    path: "/rules/changes/{changeId}/withdraw",
    method: "POST",
    roles: ["ops", "admin"],
    params: { changeId: "chg_SyntheticUnknownChg001" },
  },
  {
    path: "/rules/checks/{checkId}/state",
    method: "PUT",
    roles: ["ops"],
    params: { checkId: "chk_cal-01" },
    json: { state: "off", reason },
  },
  { path: "/rules/declaration-sync", method: "POST", roles: ["ops"] },
  { path: "/rules/snapshot-export", method: "GET", roles: ["ops"] },
  {
    path: "/accounts/anonymise",
    method: "POST",
    roles: ["ops"],
    json: { accountId: "stf_SyntheticUnknownOne001" },
  },
];

describe("the role matrix of the Bolt 13 routes (NFR7.6; BR10)", () => {
  it("refuses support everywhere, and each library role where the matrix says, with 403 ROLE_DENIED", async () => {
    const browsers = {
      ops: await signedIn(STAFF.ops),
      admin: await signedIn(STAFF.admin),
      support: await signedIn(STAFF.support),
    };
    for (const r of BOLT_13_ROUTES) {
      for (const who of ["ops", "admin", "support"] as const) {
        const answer = await browsers[who].send(r.path, r.method, {
          ...(r.params ? { params: r.params } : {}),
          ...(r.json !== undefined ? { json: r.json } : {}),
        });
        const refused =
          answer.status === 403 && (await body(answer.clone())).code === "ROLE_DENIED";
        const allowed = who !== "support" && r.roles.includes(who);
        expect({ route: `${r.method} ${r.path}`, who, refused }).toEqual({
          route: `${r.method} ${r.path}`,
          who,
          refused: !allowed,
        });
      }
    }
  });

  it("refuses a signed-out request with 401 before anything else", async () => {
    const nobody = new Browser();
    for (const r of BOLT_13_ROUTES) {
      const answer = await nobody.send(r.path, r.method, {
        ...(r.params ? { params: r.params } : {}),
        ...(r.json !== undefined ? { json: r.json } : {}),
      });
      expect(answer.status).toBe(401);
    }
  });
});

describe("the Origin check on the Bolt 13 state-changing routes (D-CD8)", () => {
  it("refuses a cross-site or Origin-less request before the session is read, and changes nothing", async () => {
    const ops = await signedIn(STAFF.ops);
    const before = await pinnedCeiling();
    for (const origin of [FOREIGN, null]) {
      for (const r of BOLT_13_ROUTES.filter((route) => route.method !== "GET")) {
        const answer = await ops.send(r.path, r.method, {
          origin,
          ...(r.params ? { params: r.params } : {}),
          ...(r.json !== undefined ? { json: r.json } : {}),
        });
        expect({ route: `${r.method} ${r.path}`, status: answer.status }).toEqual({
          route: `${r.method} ${r.path}`,
          status: 403,
        });
        expect(await body(answer)).toMatchObject({ code: "ORIGIN_REJECTED" });
      }
    }
    expect(await pinnedCeiling()).toBe(before);
    const changes = await body(await ops.send("/rules/changes", "GET", { query: "?limit=5" }));
    expect((changes.rows as Record<string, unknown>[]).every((r) => r.status !== "proposed")).toBe(
      true,
    );
  });
});
