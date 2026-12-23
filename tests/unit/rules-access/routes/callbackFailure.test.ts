// CN-IU11 (founder decision 2026-12-23, review finding 5b; internal-ui W2 step 2, AC10.2.4): every
// failure of the sign-in callback answers 303 to /internal/sign-in?reason=<code> from the closed
// list, with no body, no staff cookie, the login cookie cleared and no-store; the refusal entries are
// written as before. Synthetic data only: every account, subject and name is invented.
import { SIGN_IN_FAILURE_REASONS } from "@/contracts/shared/auth/signInReasons";
import { SECOND_STEP_REASON } from "@/units/rules-access/auth/signIn";
import { callbackFailureLocation, INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";
import { INTERNAL_PATHS } from "@/scripts/openapi/internalPaths";
import { Browser, routeEnv, SITE, STAFF, type RouteEnv } from "./routeHarness";

let env: RouteEnv;

beforeEach(async () => {
  env = await routeEnv();
});

afterEach(async () => {
  await env.cleanup();
});

const FAILED = "/internal/sign-in?reason=failed";
const SECOND_STEP = "/internal/sign-in?reason=second-step";

/** The checks every failed callback must pass. */
async function expectSentBack(answer: Response, location: string, browser?: Browser) {
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe(location);
  expect(await answer.text()).toBe("");
  expect(answer.headers.get("content-type")).toBeNull();
  expect(answer.headers.get("cache-control")).toBe("no-store");
  const cookies = answer.headers.getSetCookie();
  expect(cookies.some((c) => c.startsWith("hbc_staff="))).toBe(false);
  expect(cookies).toEqual([expect.stringMatching(/^hbc_staff_login=; .*Max-Age=0/)]);
  if (browser) expect(browser.jar.has("hbc_staff")).toBe(false);
}

/** Starts a sign-in and answers the browser and the provider's callback query. */
async function started(subject: string = STAFF.ops) {
  const browser = new Browser();
  env.provider.next = { ...env.provider.next, subject };
  const start = await browser.send("/auth/sign-in", "GET");
  const callback = env.provider.authorize(start.headers.get("location") ?? "");
  return { browser, callback };
}

const refusals = () => env.store.dumpLog().filter((e) => e.action === "sign-in-refused").length;

describe("a failed sign-in callback goes back to the sign-in page (CN-IU11)", () => {
  it("a provider error, never echoing its text", async () => {
    const { browser, callback } = await started();
    const query = `?error=access_denied&error_description=${encodeURIComponent(
      "synthetic-person@example.test token=abc",
    )}&state=${callback.searchParams.get("state")}`;
    const answer = await browser.send("/auth/callback", "GET", { query });
    expect(answer.headers.get("location")).not.toMatch(/example|token|access_denied/);
    await expectSentBack(answer, FAILED, browser);
  });

  it("a wrong state and a missing state", async () => {
    const { browser, callback } = await started();
    callback.searchParams.set("state", "synthetic-wrong-state");
    await expectSentBack(
      await browser.send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
      browser,
    );
    const other = await started();
    other.callback.searchParams.delete("state");
    await expectSentBack(
      await other.browser.send("/auth/callback", "GET", { query: other.callback.search }),
      FAILED,
    );
  });

  it("no login cookie, or a tampered one", async () => {
    const { callback } = await started();
    await expectSentBack(
      await new Browser().send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
    );
    const tampered = new Browser();
    tampered.jar.set("hbc_staff_login", "synthetic-not-sealed");
    await expectSentBack(
      await tampered.send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
    );
  });

  it("an expired login", async () => {
    const { browser, callback } = await started();
    const flow = (env.container.rulesAccess.access as unknown as { flow: { now: () => Date } })
      .flow;
    flow.now = () => new Date(Date.now() + 11 * 60_000);
    await expectSentBack(
      await browser.send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
      browser,
    );
  });

  it("a replayed callback", async () => {
    const { browser, callback } = await started();
    const login = browser.jar.get("hbc_staff_login") ?? "";
    expect((await browser.send("/auth/callback", "GET", { query: callback.search })).status).toBe(
      302,
    );
    const replay = new Browser();
    replay.jar.set("hbc_staff_login", login);
    await expectSentBack(
      await replay.send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
      replay,
    );
  });

  it.each(["bad-signature", "wrong-issuer", "wrong-audience", "expired", "wrong-nonce"] as const)(
    "a %s token",
    async (fault) => {
      env.provider.next = { ...env.provider.next, fault };
      const browser = new Browser();
      await expectSentBack(await browser.signIn(env.provider, STAFF.ops), FAILED, browser);
    },
  );

  it("no account, and an inactive account, with a refusal entry each", async () => {
    const before = refusals();
    const unknown = new Browser();
    await expectSentBack(await unknown.signIn(env.provider, "synthetic-nobody"), FAILED, unknown);
    const retired = new Browser();
    await expectSentBack(await retired.signIn(env.provider, STAFF.retired), FAILED, retired);
    expect(refusals()).toBe(before + 2);
  });

  it("a known, active account without a second factor: second-step, with a refusal entry", async () => {
    const before = refusals();
    env.provider.next = { ...env.provider.next, amr: ["pwd"] };
    const browser = new Browser();
    await expectSentBack(await browser.signIn(env.provider, STAFF.ops), SECOND_STEP, browser);
    expect(refusals()).toBe(before + 1);
  });

  it("no second factor never says second-step for an unknown or inactive account", async () => {
    env.provider.next = { ...env.provider.next, amr: ["pwd"] };
    await expectSentBack(await new Browser().signIn(env.provider, "synthetic-nobody"), FAILED);
    await expectSentBack(await new Browser().signIn(env.provider, STAFF.retired), FAILED);
  });

  it("a second factor used too long ago: failed, not second-step", async () => {
    env.provider.next = { ...env.provider.next, authAgeSeconds: 3600 };
    await expectSentBack(await new Browser().signIn(env.provider, STAFF.ops), FAILED);
  });

  it("input the boundary refuses (too many parameters)", async () => {
    const query = `?${Array.from({ length: 13 }, (_, i) => `p${i}=x`).join("&")}`;
    await expectSentBack(await new Browser().send("/auth/callback", "GET", { query }), FAILED);
  });

  it("an unexpected fault", async () => {
    const { browser, callback } = await started();
    const access = env.container.rulesAccess.access as unknown as {
      completeCallback: () => Promise<never>;
    };
    access.completeCallback = async () => {
      throw new Error("synthetic fault with synthetic-person@example.test");
    };
    await expectSentBack(
      await browser.send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
      browser,
    );
  });

  it("a refused step-up of a live session goes back to its page (W3 step 6)", async () => {
    const browser = new Browser();
    expect((await browser.signIn(env.provider, STAFF.ops)).status).toBe(302);
    const staffCookie = browser.jar.get("hbc_staff");
    env.provider.next = { ...env.provider.next, fault: "wrong-nonce" };
    const answer = await browser.signIn(env.provider, STAFF.ops, {
      via: "/auth/step-up",
      returnTo: "/internal/rules/checks/chk_los-01",
    });
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(`${SITE}/internal/rules/checks/chk_los-01`);
    expect(await answer.text()).toBe("");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const cookies = answer.headers.getSetCookie();
    expect(cookies).toEqual([expect.stringMatching(/^hbc_staff_login=; .*Max-Age=0/)]);
    // The session is unchanged: same cookie, still signed in.
    expect(browser.jar.get("hbc_staff")).toBe(staffCookie);
    expect((await env.container.rulesAccess.access.session(staffCookie)).ok).toBe(true);
  });

  it("a refused step-up with no return path goes back to Home", async () => {
    const browser = new Browser();
    expect((await browser.signIn(env.provider, STAFF.ops)).status).toBe(302);
    env.provider.next = { ...env.provider.next, fault: "wrong-nonce" };
    const answer = await browser.signIn(env.provider, STAFF.ops, { via: "/auth/step-up" });
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(`${SITE}/internal`);
  });

  it("a refused step-up whose session has ended goes to the sign-in page", async () => {
    const browser = new Browser();
    expect((await browser.signIn(env.provider, STAFF.ops)).status).toBe(302);
    env.provider.next = { ...env.provider.next, subject: STAFF.ops, fault: "wrong-nonce" };
    const start = await browser.send("/auth/step-up", "GET", {
      query: `?returnTo=${encodeURIComponent("/internal/rules/tools")}`,
    });
    expect(start.status).toBe(302);
    const callback = env.provider.authorize(start.headers.get("location") ?? "");
    browser.jar.delete("hbc_staff");
    await expectSentBack(
      await browser.send("/auth/callback", "GET", { query: callback.search }),
      FAILED,
      browser,
    );
  });

  it("a refused step-up sent with another live session goes to the sign-in page", async () => {
    const first = new Browser();
    expect((await first.signIn(env.provider, STAFF.ops)).status).toBe(302);
    const other = new Browser();
    expect((await other.signIn(env.provider, STAFF.ops)).status).toBe(302);
    env.provider.next = { ...env.provider.next, subject: STAFF.ops, fault: "wrong-nonce" };
    const start = await first.send("/auth/step-up", "GET");
    const callback = env.provider.authorize(start.headers.get("location") ?? "");
    first.jar.set("hbc_staff", other.jar.get("hbc_staff") ?? "");
    const answer = await first.send("/auth/callback", "GET", { query: callback.search });
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(FAILED);
  });

  it("a successful callback still answers 302 with the staff cookie", async () => {
    const browser = new Browser();
    const done = await browser.signIn(env.provider, STAFF.ops);
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe(`${SITE}/internal`);
    expect(browser.jar.has("hbc_staff")).toBe(true);
  });
});

describe("callbackFailureLocation and the documented answer", () => {
  it("chooses only listed reasons, from the code and the unit's reason only", () => {
    expect(SIGN_IN_FAILURE_REASONS).toEqual(["failed", "second-step"]);
    expect(callbackFailureLocation({ code: "NOT_SIGNED_IN", reason: SECOND_STEP_REASON })).toBe(
      SECOND_STEP,
    );
    expect(callbackFailureLocation({ code: "STORE_UNAVAILABLE", reason: SECOND_STEP_REASON })).toBe(
      FAILED,
    );
    for (const code of ["NOT_SIGNED_IN", "RATE_LIMITED", "VALIDATION_FAILED", "INTERNAL"]) {
      expect(callbackFailureLocation({ code, reason: "anything <script>" })).toBe(FAILED);
    }
  });

  it("documents the 302 and the 303 only, and the route is still built", () => {
    const doc = INTERNAL_PATHS["/auth/callback"]!.GET!;
    expect(doc.errors).toEqual([]);
    expect(doc.failureRedirect?.status).toBe(303);
    expect(INTERNAL_ROUTES["/auth/callback"]?.GET).toBeDefined();
  });
});
