// Step 19 (API layer, Bolt 12): the internal C2 routes in process, through the process container and
// the in-process fake provider (security-design.md sections 1 to 3; D-CD8; NFR7.4 to NFR7.11).
// Synthetic data only: every account, subject and name is invented.
import { readStaffAuthSettings, type StaffAuthSettings } from "@/units/rules-access/auth/config";
import { captureLogs } from "../../contracts/harness/logCapture";
import {
  body,
  Browser,
  FOREIGN,
  makeStale,
  routeEnv,
  SITE,
  STAFF,
  type RouteEnv,
} from "./routeHarness";

let env: RouteEnv;

beforeEach(async () => {
  env = await routeEnv();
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

const accountIdOf = async (ops: Browser, displayName: string): Promise<string> => {
  const listed = await body(await ops.send("/accounts", "GET"));
  const rows = listed.rows as { accountId: string; displayName: string }[];
  const row = rows.find((r) => r.displayName === displayName);
  if (!row) throw new Error("account not listed");
  return row.accountId;
};

describe("staff sign-in through the routes (security-design.md section 1)", () => {
  it("starts with a redirect to the provider: PKCE S256, state, nonce, max_age=300 and a sealed login cookie", async () => {
    const browser = new Browser();
    const started = await browser.send("/auth/sign-in", "GET");
    expect(started.status).toBe(302);
    const location = new URL(started.headers.get("location") ?? "");
    expect(location.origin).toBe(env.provider.issuer);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("max_age")).toBe("300");
    expect(location.searchParams.get("redirect_uri")).toBe(`${SITE}/internal/api/auth/callback`);
    for (const p of ["state", "nonce", "code_challenge"])
      expect(location.searchParams.get(p)).toBeTruthy();
    const [cookie] = started.headers.getSetCookie();
    expect(cookie).toMatch(
      /^hbc_staff_login=[^;]+; Path=\/internal\/api\/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/,
    );
    expect(started.headers.get("cache-control")).toBe("no-store");
  });

  it("signs in with a second factor: sets hbc_staff on the internal path, clears the login cookie and logs the sign-in", async () => {
    const browser = new Browser();
    const done = await browser.signIn(env.provider, STAFF.ops, { returnTo: "/internal/accounts" });
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe(`${SITE}/internal/accounts`);
    const cookies = done.headers.getSetCookie();
    expect(cookies).toContainEqual(expect.stringMatching(/^hbc_staff_login=; .*Max-Age=0$/));
    expect(cookies).toContainEqual(
      expect.stringMatching(
        /^hbc_staff=[^;]+; Path=\/internal; HttpOnly; Secure; SameSite=Lax; Max-Age=28800$/,
      ),
    );
    expect(cookies.join("\n")).not.toMatch(/Domain=/i);
    expect(browser.jar.has("hbc_staff_login")).toBe(false);
    expect(env.store.dumpLog().map((e) => [e.action, e.channel])).toEqual([["sign-in", "web"]]);
  });

  it("never returns to another site or an API route", async () => {
    for (const returnTo of [
      "https://attacker.example/x",
      "//attacker.example",
      "/internal/api/accounts",
      "/api/session",
    ]) {
      const browser = new Browser();
      const done = await browser.signIn(env.provider, STAFF.ops, { returnTo });
      expect(done.headers.get("location")).toBe(`${SITE}/internal`);
    }
  });

  it.each(["bad-signature", "wrong-nonce", "expired"] as const)(
    "refuses a %s token: 303 to sign-in (CN-IU11), no staff cookie, the login cookie cleared",
    async (fault) => {
      env.provider.next = { ...env.provider.next, fault };
      const browser = new Browser();
      const done = await browser.signIn(env.provider, STAFF.ops);
      expect(done.status).toBe(303);
      expect(done.headers.get("location")).toBe("/internal/sign-in?reason=failed");
      expect(await done.text()).toBe("");
      expect(browser.jar.has("hbc_staff")).toBe(false);
      expect(done.headers.getSetCookie()).toEqual([expect.stringMatching(/^hbc_staff_login=; /)]);
    },
  );

  it("refuses a sign-in without a second factor, an inactive account and a replayed callback", async () => {
    // Every refusal is a 303 back to sign-in (CN-IU11); the reasons are tested in callbackFailure.test.ts.
    env.provider.next = { ...env.provider.next, amr: ["pwd"] };
    expect((await new Browser().signIn(env.provider, STAFF.ops)).status).toBe(303);
    env.provider.next = { ...env.provider.next, amr: ["pwd", "mfa"] };
    expect((await new Browser().signIn(env.provider, STAFF.retired)).status).toBe(303);
    // A replay: the same callback with a captured login cookie finds no state row the second time.
    const browser = new Browser();
    env.provider.next = { ...env.provider.next, subject: STAFF.ops };
    const started = await browser.send("/auth/sign-in", "GET");
    const callback = env.provider.authorize(started.headers.get("location") ?? "");
    const login = browser.jar.get("hbc_staff_login");
    expect((await browser.send("/auth/callback", "GET", { query: callback.search })).status).toBe(
      302,
    );
    const replay = new Browser();
    replay.jar.set("hbc_staff_login", login ?? "");
    expect((await replay.send("/auth/callback", "GET", { query: callback.search })).status).toBe(
      303,
    );
    expect(
      env.store.dumpLog().filter((e) => e.action === "sign-in-refused").length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("the role matrix through the routes (NFR7.6; BR10)", () => {
  it("refuses a signed-out request, a tampered cookie and the family cookie with 401 NOT_SIGNED_IN", async () => {
    const ops = await signedIn(STAFF.ops);
    const tampered = new Browser();
    tampered.jar.set("hbc_staff", `${ops.jar.get("hbc_staff")}x`);
    for (const browser of [new Browser(), tampered]) {
      for (const [path, method] of [
        ["/accounts", "GET"],
        ["/access-log", "GET"],
        ["/auth/step-up", "GET"],
      ] as const) {
        const answer = await browser.send(path, method);
        expect(answer.status).toBe(401);
        expect(await body(answer)).toMatchObject({ code: "NOT_SIGNED_IN" });
      }
    }
    const family = new Browser();
    const answer = await family.send("/accounts", "GET", {
      cookie: "hbc_session=ses_SyntheticFamily00000001",
    });
    expect(answer.status).toBe(401);
  });

  it("lets ops list accounts without subjects, and refuses support and domain admins with 403 ROLE_DENIED", async () => {
    const ops = await signedIn(STAFF.ops);
    const listed = await ops.send("/accounts", "GET", { query: "?limit=2" });
    expect(listed.status).toBe(200);
    const page = await body(listed);
    expect(page.rows).toHaveLength(2);
    expect(page.next).toEqual(expect.any(String));
    expect(JSON.stringify(page)).not.toMatch(/synthetic-route-|fake-provider/);
    for (const subject of [STAFF.support, STAFF.admin]) {
      const other = await signedIn(subject);
      const refused = await other.send("/accounts", "GET");
      expect(refused.status).toBe(403);
      expect(await body(refused)).toMatchObject({ code: "ROLE_DENIED" });
    }
  });

  it("logs every reading of the access log, allowed or refused, and answers newest first", async () => {
    const ops = await signedIn(STAFF.ops);
    const support = await signedIn(STAFF.support);
    expect((await support.send("/access-log", "GET")).status).toBe(403);
    const read = await ops.send("/access-log", "GET");
    expect(read.status).toBe(200);
    const rows = (await body(read)).rows as {
      action: string;
      targetType?: string;
      outcome: string;
      at: string;
    }[];
    // The reading itself is written before the page is read, so it is on the page.
    expect(rows).toContainEqual(
      expect.objectContaining({ action: "read", targetType: "access-log", outcome: "allowed" }),
    );
    const times = rows.map((r) => r.at);
    expect(times).toEqual([...times].sort().reverse());
    expect(rows).toContainEqual(
      expect.objectContaining({
        action: "role-denied",
        targetType: "access-log",
        outcome: "denied",
      }),
    );
  });

  it("refuses unknown query and body fields with 422 VALIDATION_FAILED", async () => {
    const ops = await signedIn(STAFF.ops);
    expect((await ops.send("/accounts", "GET", { query: "?limit=0" })).status).toBe(422);
    expect((await ops.send("/accounts", "GET", { query: "?limit=201" })).status).toBe(422);
    expect((await ops.send("/access-log", "GET", { query: "?search=name" })).status).toBe(422);
    const extra = await ops.send("/accounts/activate", "POST", {
      json: { accountId: "stf_SyntheticUnknownOne001", note: "x" },
    });
    expect(extra.status).toBe(422);
    expect(await body(extra)).toEqual({ code: "VALIDATION_FAILED", message: expect.any(String) });
  });
});

describe("the Origin check on state-changing routes (D-CD8)", () => {
  it("refuses a cross-site or Origin-less POST and PUT before the session is read; the session lives on", async () => {
    const ops = await signedIn(STAFF.ops);
    for (const origin of [FOREIGN, null, "http://localhost:3100.attacker.example"]) {
      for (const [path, method, json] of [
        ["/auth/sign-out", "POST", undefined],
        [
          "/accounts",
          "POST",
          { displayName: "X", issuer: "https://x.test", subject: "x", roles: ["ops"] },
        ],
        ["/accounts/roles", "PUT", { accountId: "stf_SyntheticUnknownOne001", roles: ["ops"] }],
        ["/accounts/deactivate", "POST", { accountId: "stf_SyntheticUnknownOne001" }],
      ] as const) {
        const answer = await ops.send(path, method, { origin, json });
        expect(answer.status).toBe(403);
        expect(await body(answer)).toMatchObject({ code: "ORIGIN_REJECTED" });
        expect(answer.headers.getSetCookie()).toEqual([]);
      }
    }
    expect((await ops.send("/accounts", "GET")).status).toBe(200);
  });
});

describe("account management and step-up through the routes (BR9.4 to BR9.7; NFR7.5)", () => {
  it("adds an account right after sign-in, then asks for a step-up once the second factor is stale", async () => {
    const ops = await signedIn(STAFF.ops);
    const added = await ops.send("/accounts", "POST", {
      json: {
        displayName: "Synthetic New Staff",
        issuer: env.provider.issuer,
        subject: "synthetic-route-new",
        roles: ["support"],
      },
    });
    expect(added.status).toBe(201);
    expect(await body(added)).toEqual({ accountId: expect.stringMatching(/^stf_/) });
    await makeStale(env, ops);
    const stale = await ops.send("/accounts", "POST", {
      json: {
        displayName: "Synthetic Later",
        issuer: env.provider.issuer,
        subject: "synthetic-route-later",
        roles: ["support"],
      },
    });
    expect(stale.status).toBe(401);
    expect(await body(stale)).toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(stale.headers.get("link")).toBe('</internal/api/auth/step-up>; rel="step-up"');
    // The step-up keeps the same session and cookie and makes the next try pass.
    const before = ops.jar.get("hbc_staff");
    env.provider.next = { ...env.provider.next, authAgeSeconds: 2 };
    const stepped = await ops.signIn(env.provider, STAFF.ops, { via: "/auth/step-up" });
    expect(stepped.status).toBe(302);
    expect(ops.jar.get("hbc_staff")).toBe(before);
    expect(env.provider.requests.at(-1)?.get("prompt")).toBe("login");
    const again = await ops.send("/accounts", "POST", {
      json: {
        displayName: "Synthetic Later",
        issuer: env.provider.issuer,
        subject: "synthetic-route-later",
        roles: ["support"],
      },
    });
    expect(again.status).toBe(201);
  });

  it("sets roles, deactivates and activates an account, and keeps the last active ops account", async () => {
    const ops = await signedIn(STAFF.ops);
    const support = await accountIdOf(ops, "Synthetic Route Support");
    expect(
      (
        await ops.send("/accounts/roles", "PUT", {
          json: { accountId: support, roles: ["support", "domain-admin"] },
        })
      ).status,
    ).toBe(204);
    expect(
      (await ops.send("/accounts/deactivate", "POST", { json: { accountId: support } })).status,
    ).toBe(204);
    expect(
      (await ops.send("/accounts/activate", "POST", { json: { accountId: support } })).status,
    ).toBe(204);
    const unknown = await ops.send("/accounts/activate", "POST", {
      json: { accountId: "stf_SyntheticUnknownOne001" },
    });
    expect(unknown.status).toBe(404);
    const other = await accountIdOf(ops, "Synthetic Route Ops Two");
    expect(
      (await ops.send("/accounts/deactivate", "POST", { json: { accountId: other } })).status,
    ).toBe(204);
    const self = await accountIdOf(ops, "Synthetic Route Ops");
    const last = await ops.send("/accounts/deactivate", "POST", { json: { accountId: self } });
    expect(last.status).toBe(422);
    const actions = env.store.dumpLog().map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(["roles-changed", "account-deactivated", "account-activated"]),
    );
  });
});

describe("sign-out, health and limits", () => {
  it("signs out: 204, the cookie cleared, the provider's end-session address in Link, and the old cookie refused", async () => {
    const ops = await signedIn(STAFF.ops);
    const cookie = ops.jar.get("hbc_staff");
    const out = await ops.send("/auth/sign-out", "POST");
    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^hbc_staff=; Path=\/internal; .*Max-Age=0$/),
    ]);
    expect(out.headers.get("link")).toMatch(
      new RegExp(`^<${env.provider.issuer}/end-session\\?.*>; rel="end-session"$`),
    );
    const old = new Browser();
    old.jar.set("hbc_staff", cookie ?? "");
    expect((await old.send("/accounts", "GET")).status).toBe(401);
    expect(env.store.dumpLog().at(-1)).toMatchObject({ action: "sign-out" });
    // Signing out with no session is still a clean 204.
    expect((await new Browser().send("/auth/sign-out", "POST")).status).toBe(204);
  });

  it("answers the health route without a session, and 503 when the store is down", async () => {
    const up = await new Browser().send("/health", "GET");
    expect([up.status, await body(up)]).toEqual([200, { status: "ok" }]);
    env.store.down = true;
    const down = await new Browser().send("/health", "GET");
    expect(down.status).toBe(503);
    expect(await body(down)).toMatchObject({ code: "STORE_UNAVAILABLE" });
  });

  it("refuses the 11th sign-in start in a minute from one address with 429 RATE_LIMITED", async () => {
    await env.cleanup();
    env = await routeEnv({ STAFF_CLIENT_ADDRESS_HEADER: "x-real-ip" });
    const from = (ip: string) =>
      new Browser().send("/auth/sign-in", "GET", { headers: { "x-real-ip": ip } });
    for (let i = 0; i < 10; i += 1) expect((await from("203.0.113.9")).status).toBe(302);
    const limited = await from("203.0.113.9");
    expect(limited.status).toBe(429);
    expect(await body(limited)).toMatchObject({ code: "RATE_LIMITED" });
    expect((await from("203.0.113.10")).status).toBe(302);
  });

  // Review R-02: in the launch profile the sign-in limit fails closed. The container refuses to build
  // in the launch profile (BR10.6), so the launch settings are read here and given to its access.
  const useLaunchSettings = () => {
    const launch = readStaffAuthSettings(
      { STAFF_CLIENT_ADDRESS_HEADER: "x-real-ip" },
      "launch",
      SITE,
    );
    if (!launch.ok) throw new Error(launch.error.reason);
    const access = env.container.rulesAccess.access as unknown as { settings: StaffAuthSettings };
    access.settings = {
      ...access.settings,
      clientAddressHeader: launch.value.clientAddressHeader,
      requireClientAddress: launch.value.requireClientAddress,
    };
  };

  it("launch profile: refuses a sign-in start whose client-address header is missing, with 429", async () => {
    useLaunchSettings();
    const answer = await new Browser().send("/auth/sign-in", "GET");
    expect(answer.status).toBe(429);
    expect(await body(answer)).toMatchObject({ code: "RATE_LIMITED" });
    // The callback is sign-in limited too; being a navigation, it answers 303 to sign-in (CN-IU11).
    const callback = await new Browser().send("/auth/callback", "GET", { query: "?code=x" });
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/internal/sign-in?reason=failed");
  });

  it("launch profile: refuses a client-address header over 64 characters, never the shared bucket", async () => {
    useLaunchSettings();
    const answer = await new Browser().send("/auth/sign-in", "GET", {
      headers: { "x-real-ip": "1".repeat(65) },
    });
    expect(answer.status).toBe(429);
    expect(await body(answer)).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("launch profile: lets a sign-in start with the header through, limited per address", async () => {
    useLaunchSettings();
    const from = (ip: string) =>
      new Browser().send("/auth/sign-in", "GET", { headers: { "x-real-ip": ip } });
    expect((await from("198.51.100.20")).status).toBe(302);
    expect((await from("198.51.100.21")).status).toBe(302);
  });

  it("outside launch: a sign-in start with no header still uses the shared bucket", async () => {
    await env.cleanup();
    env = await routeEnv({ STAFF_CLIENT_ADDRESS_HEADER: "x-real-ip" });
    expect(env.container.rulesAccess.access.settings.requireClientAddress).toBeUndefined();
    expect((await new Browser().send("/auth/sign-in", "GET")).status).toBe(302);
  });

  it("refuses the 121st API request in a minute from one session", async () => {
    const ops = await signedIn(STAFF.ops);
    let last: Response | undefined;
    for (let i = 0; i < 121; i += 1)
      last = await ops.send("/accounts", "GET", { query: "?limit=1" });
    expect(last?.status).toBe(429);
  });

  it("sends the security headers on every answer and keeps tokens, subjects and names out of the logs", async () => {
    const logs = captureLogs();
    let answers: Response[] = [];
    let cookie = "";
    try {
      const ops = await signedIn(STAFF.ops);
      cookie = ops.jar.get("hbc_staff") ?? "";
      answers = [
        await ops.send("/accounts", "GET"),
        await ops.send("/accounts", "POST", { origin: FOREIGN }),
        await new Browser().send("/access-log", "GET"),
        await ops.send("/auth/sign-out", "POST"),
      ];
      await env.container.rulesAccess.access.relay.run();
    } finally {
      logs.stop();
    }
    for (const answer of answers) {
      expect(answer.headers.get("cache-control")).toBe("no-store");
      expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
      expect(answer.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
    const raw = logs.raw();
    for (const canary of [STAFF.ops, "Synthetic Route Ops", cookie, cookie.split(".")[0]])
      expect(raw).not.toContain(canary);
  });
});
