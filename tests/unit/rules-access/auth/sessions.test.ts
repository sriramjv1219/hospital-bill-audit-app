// Step 18 (business logic, Bolt 12): sessions, sign-in rules and sign-out without a provider (BR9.1,
// BR9.2; NFR7.4, NFR7.5). The verified identity is handed in directly, as the callback would after
// its checks. Synthetic data only.
import type { StaffId } from "@/contracts/types/ids";
import { newId, newSecretToken } from "@/contracts/server/ids/newId";
import { fail } from "@/contracts/server/errors/result";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { SESSION_LIMITS } from "@/units/rules-access/auth/sessions";
import { seal, SESSION_PURPOSE } from "@/units/rules-access/auth/tokens";
import type { StaffAccount } from "@/units/rules-access/model/access";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { clock, NOW } from "../helpers";

const ISSUER = "https://fake-provider.test";

function setup() {
  const c = clock();
  const store = new InMemoryAccessStore(c.now);
  const key = Buffer.from(newSecretToken(), "base64url");
  const access = new InternalAccess({
    store,
    settings: { cookieKey: key, signedOutPath: "/internal" },
    now: c.now,
  });
  const account = (overrides: Partial<StaffAccount> = {}) => {
    const a: StaffAccount = {
      staffId: newId("StaffId") as StaffId,
      displayName: "Synthetic Person",
      roles: ["ops"],
      issuer: ISSUER,
      subject: `synthetic-${newId("StaffId").slice(4, 14)}`,
      active: true,
      createdAt: NOW.toISOString(),
      ...overrides,
    };
    store.seedAccount(a);
    return a;
  };
  const signIn = (a: StaffAccount, strong = true) =>
    access.core.signIn(
      { issuer: a.issuer, subject: a.subject, strongSignIn: strong },
      { secondFactorAt: c.now().toISOString() },
    );
  return { c, store, key, access, account, signIn };
}

describe("staff sessions (BR9.2; NFR7.4, NFR7.5)", () => {
  it("refuses a missing, tampered, foreign-key or garbage cookie with NOT_SIGNED_IN", async () => {
    const { access, account, signIn } = setup();
    const signed = await signIn(account());
    if (!signed.ok) throw new Error("sign-in failed");
    const cookie = signed.value.cookie;
    const tampered = `${cookie.slice(0, 5)}${cookie[5] === "A" ? "B" : "A"}${cookie.slice(6)}`;
    const otherKey = seal(Buffer.alloc(32, 7), SESSION_PURPOSE, cookie.split(".")[0]);
    for (const bad of [undefined, "", "garbage", tampered, otherKey, `${cookie}x`]) {
      expect(await access.session(bad)).toMatchObject({
        ok: false,
        error: { code: "NOT_SIGNED_IN" },
      });
    }
    expect((await access.session(cookie)).ok).toBe(true);
  });

  it("ends a session idle for over 30 minutes, and keeps one in use", async () => {
    const { c, store, access, account, signIn } = setup();
    const signed = await signIn(account());
    if (!signed.ok) throw new Error("sign-in failed");
    for (let i = 0; i < 4; i += 1) {
      c.advance(SESSION_LIMITS.idleMs - 60_000);
      expect((await access.session(signed.value.cookie)).ok).toBe(true);
    }
    c.advance(SESSION_LIMITS.idleMs + 1);
    expect(await access.session(signed.value.cookie)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const s = await store.getSession(signed.value.staffSessionId);
    expect(s.ok && s.value).toMatchObject({ endReason: "idle" });
  });

  it("ends a session 8 hours after it started, however busy", async () => {
    const { c, store, access, account, signIn } = setup();
    const signed = await signIn(account());
    if (!signed.ok) throw new Error("sign-in failed");
    for (let t = 0; t < SESSION_LIMITS.maxMs - 20 * 60_000; t += 20 * 60_000) {
      c.advance(20 * 60_000);
      expect((await access.session(signed.value.cookie)).ok).toBe(true);
    }
    c.advance(20 * 60_000);
    expect(await access.session(signed.value.cookie)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const s = await store.getSession(signed.value.staffSessionId);
    expect(s.ok && s.value).toMatchObject({ endReason: "expired" });
  });

  it("ends the session of an account that is no longer active", async () => {
    const { store, access, account, signIn } = setup();
    const a = account();
    const signed = await signIn(a);
    if (!signed.ok) throw new Error("sign-in failed");
    await store.withAccountsLock((tx) =>
      tx.updateAccount(a.staffId, { active: false, deactivatedAt: NOW.toISOString() }),
    );
    expect(await access.session(signed.value.cookie)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const s = await store.getSession(signed.value.staffSessionId);
    expect(s.ok && s.value).toMatchObject({ endReason: "deactivated" });
  });

  it("checks a session named by a C13 caller: it must be the caller's own and open", async () => {
    const { access, account, signIn } = setup();
    const a = account();
    const b = account();
    const signed = await signIn(a);
    if (!signed.ok) throw new Error("sign-in failed");
    expect((await access.sessions.check(a.staffId, signed.value.staffSessionId)).ok).toBe(true);
    expect(await access.sessions.check(b.staffId, signed.value.staffSessionId)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(await access.sessions.check(a.staffId, newId("StaffSessionId"))).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });

  it("counts a second factor as fresh for 10 minutes only (step-up window)", async () => {
    const { c, access, account, signIn } = setup();
    const signed = await signIn(account());
    if (!signed.ok) throw new Error("sign-in failed");
    c.advance(SESSION_LIMITS.stepUpMs - 1_000);
    const fresh = await access.session(signed.value.cookie);
    expect(fresh.ok && access.sessions.hasFreshSecondFactor(fresh.value.session)).toBe(true);
    c.advance(2_000);
    const stale = await access.session(signed.value.cookie);
    expect(stale.ok && access.sessions.hasFreshSecondFactor(stale.value.session)).toBe(false);
    expect(
      await access.gate.requireStepUp(signed.value.staffId, signed.value.staffSessionId),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
    expect(await access.gate.requireStepUp(signed.value.staffId, undefined)).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
  });
});

describe("the sign-in rules (BR9.1)", () => {
  it("refuses an identity not marked as a strong sign-in, even for an active account", async () => {
    const { store, account, signIn } = setup();
    const a = account();
    expect(await signIn(a, false)).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    expect(store.dumpLog().map((e) => [e.action, e.staffId])).toEqual([
      ["sign-in-refused", a.staffId],
    ]);
  });

  it("refuses the sign-in and makes no session when its entry cannot be written (BR11.2)", async () => {
    const { store, account, signIn } = setup();
    const a = account();
    store.failBetweenLogAndOutbox = true;
    expect(await signIn(a)).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    const sessions = await store.withAccountsLock((tx) =>
      tx.endSessionsOf(a.staffId, "replaced", NOW.toISOString()),
    );
    expect(sessions).toEqual({ ok: true, value: 0 });
  });

  it("answers INTERNAL and logs a refusal when the session cannot be made after the entry", async () => {
    const { store, account, signIn } = setup();
    const a = account();
    jest.spyOn(store, "createSession").mockResolvedValueOnce(fail("STORE_UNAVAILABLE", "down"));
    expect(await signIn(a)).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    expect(store.dumpLog().map((e) => e.action)).toEqual(["sign-in", "sign-in-refused"]);
  });

  it("logs at most 100 refusals a day per address for identities that match no account (NFR7.8)", async () => {
    const { c, store, access } = setup();
    const refuse = (address: string) =>
      access.core.signIn(
        { issuer: ISSUER, subject: "synthetic-nobody", strongSignIn: true },
        { clientAddress: address },
      );
    for (let i = 0; i < 105; i += 1) await refuse("198.51.100.1");
    expect(store.dumpLog()).toHaveLength(100);
    await refuse("198.51.100.2");
    expect(store.dumpLog()).toHaveLength(101);
    c.advance(24 * 3_600_000);
    await refuse("198.51.100.1");
    expect(store.dumpLog()).toHaveLength(102);
  });
});

describe("sign-out (BR9.2)", () => {
  it("ends the session, logs the sign-out naming the session record, and refuses its cookie afterwards", async () => {
    const { store, access, account, signIn } = setup();
    const a = account();
    const signed = await signIn(a);
    if (!signed.ok) throw new Error("sign-in failed");
    expect(await access.signOut(signed.value.cookie, "http://localhost:3000/internal")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await access.session(signed.value.cookie)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(store.dumpLog().at(-1)).toMatchObject({
      action: "sign-out",
      staffId: a.staffId,
      targetId: signed.value.staffSessionId,
    });
    // Signing out again is already done: no second entry.
    expect((await access.core.signOut(signed.value.staffSessionId)).ok).toBe(true);
    expect(store.dumpLog().filter((e) => e.action === "sign-out")).toHaveLength(1);
  });

  it("still ends the session when the log store refuses, and reports STORE_UNAVAILABLE", async () => {
    const { store, access, account, signIn } = setup();
    const signed = await signIn(account());
    if (!signed.ok) throw new Error("sign-in failed");
    store.failBetweenLogAndOutbox = true;
    expect(await access.core.signOut(signed.value.staffSessionId)).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
    expect(await access.session(signed.value.cookie)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });
});
