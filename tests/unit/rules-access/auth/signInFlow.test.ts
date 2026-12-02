// Step 18 (business logic, Bolt 12): the OpenID Connect sign-in and step-up against the fake provider
// (NFR7.2, NFR7.5, NFR7.14; BR9.1, BR9.2). Each bad token is refused with NOT_SIGNED_IN; the good one
// makes a session whose token only the cookie holds. Synthetic data only.
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { authHarness, cookieOf } from "./authHarness";

describe("staff sign-in through the provider (security-design.md section 1)", () => {
  it("signs an active account in with a second factor: one session, its hash stored, the sign-in logged first", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const result = await h.signIn(ops.subject, { returnTo: "/internal/accounts" });
    expect(result).toMatchObject({ ok: true, value: { returnTo: "/internal/accounts" } });
    const cookie = cookieOf(result);
    const active = await h.access.session(cookie);
    if (!active.ok) throw new Error("no session");
    expect(active.value.account.staffId).toBe(ops.staffId);
    expect(active.value.session.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(cookie).not.toContain(active.value.session.tokenHash);
    expect(active.value.session.lastSecondFactorAt).toBeDefined();
    const log = h.store.dumpLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      staffId: ops.staffId,
      action: "sign-in",
      targetType: "staff-session",
      targetId: active.value.session.staffSessionId,
      outcome: "allowed",
      channel: "web",
    });
  });

  it("asks the provider with PKCE S256, state, nonce and max_age=300, and only for openid", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    await h.signIn(ops.subject);
    const params = h.provider.requests[0];
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get("state")).toBeTruthy();
    expect(params.get("nonce")).toBeTruthy();
    expect(params.get("max_age")).toBe("300");
    expect(params.get("prompt")).toBeNull();
    expect(params.get("scope")).toBe("openid");
  });

  it.each([
    ["a wrong signature", "bad-signature"],
    ["a wrong issuer", "wrong-issuer"],
    ["a wrong audience", "wrong-audience"],
    ["an expired token", "expired"],
    ["a wrong nonce", "wrong-nonce"],
    ["no auth_time", "no-auth-time"],
  ] as const)("refuses %s with NOT_SIGNED_IN and makes no session", async (_name, fault) => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    h.provider.next = { ...h.provider.next, fault };
    const result = await h.signIn(ops.subject);
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    expect(h.store.dumpLog().map((e) => e.action)).toEqual(["sign-in-refused"]);
    expect(h.store.dumpLog()[0].staffId).toBeUndefined();
  });

  it("refuses a sign-in without a second factor in amr, and one whose auth_time is over 5 minutes old", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    h.provider.next = { ...h.provider.next, amr: ["pwd"] };
    expect(await h.signIn(ops.subject)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    h.provider.next = { ...h.provider.next, amr: ["pwd", "mfa"], authAgeSeconds: 6 * 60 };
    expect(await h.signIn(ops.subject)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    h.provider.next = { ...h.provider.next, authAgeSeconds: 4 * 60 };
    expect((await h.signIn(ops.subject)).ok).toBe(true);
  });

  it("refuses an unknown identity and a deactivated account, logging each refusal", async () => {
    const h = authHarness();
    const off = h.account(["ops"], { active: false });
    expect(await h.signIn("synthetic-nobody")).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(await h.signIn(off.subject)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const log = h.store.dumpLog();
    expect(log.map((e) => [e.action, e.staffId])).toEqual([
      ["sign-in-refused", undefined],
      ["sign-in-refused", off.staffId],
    ]);
  });

  it("uses a state once: replaying the same callback is refused", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const started = await h.access.beginSignIn(null);
    if (!started.ok) throw new Error("start failed");
    h.provider.next = { ...h.provider.next, subject: ops.subject };
    const callback = h.provider.authorize(started.value.redirect);
    const input = {
      callback,
      loginCookie: started.value.loginCookie,
      sessionCookie: undefined,
      clientAddress: "198.51.100.7",
    };
    expect((await h.access.completeCallback(input)).ok).toBe(true);
    expect(await h.access.completeCallback(input)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });

  it("refuses a replayed code under a fresh state: the provider refuses the second exchange", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    h.provider.next = { ...h.provider.next, subject: ops.subject };
    const first = await h.access.beginSignIn(null);
    if (!first.ok) throw new Error("start failed");
    const firstCallback = h.provider.authorize(first.value.redirect);
    expect(
      (
        await h.access.completeCallback({
          callback: firstCallback,
          loginCookie: first.value.loginCookie,
          sessionCookie: undefined,
          clientAddress: "a",
        })
      ).ok,
    ).toBe(true);
    const second = await h.access.beginSignIn(null);
    if (!second.ok) throw new Error("start failed");
    const secondState = new URL(second.value.redirect).searchParams.get("state") as string;
    const replay = new URL(firstCallback);
    replay.searchParams.set("state", secondState);
    const result = await h.access.completeCallback({
      callback: replay,
      loginCookie: second.value.loginCookie,
      sessionCookie: undefined,
      clientAddress: "a",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    expect(h.provider.tokenCalls.refused).toBe(1);
  });

  it("refuses a callback whose state does not match the login cookie, a forged cookie and no cookie", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    h.provider.next = { ...h.provider.next, subject: ops.subject };
    const started = await h.access.beginSignIn(null);
    if (!started.ok) throw new Error("start failed");
    const callback = h.provider.authorize(started.value.redirect);
    const wrongState = new URL(callback);
    wrongState.searchParams.set("state", "not-the-state");
    const forged = `${started.value.loginCookie.split(".")[0]}.AAAA`;
    for (const [cb, cookie] of [
      [wrongState, started.value.loginCookie],
      [callback, forged],
      [callback, undefined],
    ] as const) {
      expect(
        await h.access.completeCallback({
          callback: cb,
          loginCookie: cookie,
          sessionCookie: undefined,
          clientAddress: "a",
        }),
      ).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    }
    // The real callback still works: the failed attempts did not use the state.
    expect(
      (
        await h.access.completeCallback({
          callback,
          loginCookie: started.value.loginCookie,
          sessionCookie: undefined,
          clientAddress: "a",
        })
      ).ok,
    ).toBe(true);
  });

  it("refuses a login cookie older than 10 minutes", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    h.provider.next = { ...h.provider.next, subject: ops.subject };
    const started = await h.access.beginSignIn(null);
    if (!started.ok) throw new Error("start failed");
    const callback = h.provider.authorize(started.value.redirect);
    h.clock.advance(10 * 60_000 + 1);
    expect(
      await h.access.completeCallback({
        callback,
        loginCookie: started.value.loginCookie,
        sessionCookie: undefined,
        clientAddress: "a",
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
  });

  it("ends the browser's earlier session when it signs in again (replaced)", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const first = cookieOf(await h.signIn(ops.subject));
    const second = cookieOf(await h.signIn(ops.subject, { sessionCookie: first }));
    expect(await h.access.session(first)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect((await h.access.session(second)).ok).toBe(true);
  });

  it("works as a confidential client too, sending the client secret to the token endpoint", async () => {
    const h = authHarness({ clientSecret: "synthetic-client-secret-not-real" });
    const ops = h.account(["ops"]);
    expect((await h.signIn(ops.subject)).ok).toBe(true);
  });

  it("only returns to an internal screen: anything else goes to /internal", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    for (const bad of [
      "https://evil.test/",
      "//evil.test",
      "/internal/api/accounts",
      "/family",
      "/internal/../x",
    ]) {
      expect(await h.signIn(ops.subject, { returnTo: bad })).toMatchObject({
        ok: true,
        value: { returnTo: "/internal" },
      });
    }
  });

  it("answers NOT_SIGNED_IN for every step when no provider is configured", async () => {
    const h = authHarness();
    const bare = new InternalAccess({
      store: h.store,
      settings: { cookieKey: Buffer.alloc(32, 1), signedOutPath: "/internal" },
    });
    expect(await bare.beginSignIn(null)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(await bare.beginStepUp("x", null)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(
      await bare.completeCallback({
        callback: new URL("http://x/"),
        loginCookie: undefined,
        sessionCookie: undefined,
        clientAddress: "a",
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
  });
});

/**
 * Moves a session's second factor 11 minutes into the past. The app's clock stays with the fake
 * provider's, whose tokens are timed by the real clock.
 */
async function makeStale(h: ReturnType<typeof authHarness>, cookie: string) {
  const s = await h.access.session(cookie);
  if (!s.ok) throw new Error("no session");
  await h.store.setSecondFactor(
    s.value.session.staffSessionId,
    new Date(Date.now() - 11 * 60_000).toISOString(),
  );
}

describe("step-up on the current session (NFR7.5)", () => {
  it("asks with prompt=login and max_age=0 and moves only lastSecondFactorAt, keeping the session", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const cookie = cookieOf(await h.signIn(ops.subject));
    const before = await h.access.session(cookie);
    if (!before.ok) throw new Error("no session");
    await makeStale(h, cookie);
    const stale = await h.access.session(cookie);
    expect(stale.ok && h.access.sessions.hasFreshSecondFactor(stale.value.session)).toBe(false);
    const stepped = await h.stepUp(cookie, ops.subject);
    expect(stepped).toMatchObject({ ok: true });
    expect(stepped.ok && stepped.value.cookie).toBeUndefined();
    const params = h.provider.requests[1];
    expect(params.get("prompt")).toBe("login");
    expect(params.get("max_age")).toBe("0");
    const after = await h.access.session(cookie);
    if (!after.ok) throw new Error("no session");
    expect(after.value.session.staffSessionId).toBe(before.value.session.staffSessionId);
    expect(h.access.sessions.hasFreshSecondFactor(after.value.session)).toBe(true);
  });

  it("refuses a different person's second factor and logs it as sign-in-refused", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const other = h.account(["ops"]);
    const cookie = cookieOf(await h.signIn(ops.subject));
    expect(await h.stepUp(cookie, other.subject)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(h.store.dumpLog().at(-1)).toMatchObject({
      action: "sign-in-refused",
      staffId: ops.staffId,
    });
  });

  it("refuses a step-up whose auth_time is over 2 minutes old", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const cookie = cookieOf(await h.signIn(ops.subject));
    h.provider.next = { ...h.provider.next, authAgeSeconds: 150 };
    expect(await h.stepUp(cookie, ops.subject)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });

  it("binds a step-up to its session: finishing it from another session steps up neither", async () => {
    const h = authHarness();
    const ops = h.account(["ops"]);
    const a = cookieOf(await h.signIn(ops.subject));
    const b = cookieOf(await h.signIn(ops.subject));
    await makeStale(h, a);
    await makeStale(h, b);
    const started = await h.access.beginStepUp(a, null);
    if (!started.ok) throw new Error("start failed");
    h.provider.next = { ...h.provider.next, subject: ops.subject };
    const callback = h.provider.authorize(started.value.redirect);
    const result = await h.access.completeCallback({
      callback,
      loginCookie: started.value.loginCookie,
      sessionCookie: b,
      clientAddress: "a",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    for (const cookie of [a, b]) {
      const s = await h.access.session(cookie);
      expect(s.ok && h.access.sessions.hasFreshSecondFactor(s.value.session)).toBe(false);
    }
  });

  it("needs a signed-in session to start", async () => {
    const h = authHarness();
    expect(await h.access.beginStepUp(undefined, null)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });
});
