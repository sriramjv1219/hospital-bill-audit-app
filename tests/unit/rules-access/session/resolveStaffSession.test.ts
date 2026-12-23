// Change note CN-IU1 (internal-ui W1; BR1.1): `resolveStaffSession` answers the staff member behind
// an `hbc_staff` cookie for the page guard, touches the idle clock, and writes no access-log entry.
// Synthetic data only: every name and subject is invented.
import type { StaffId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { newId, newSecretToken } from "@/contracts/server/ids/newId";
import { createRulesAccess } from "@/units/rules-access";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { SESSION_LIMITS } from "@/units/rules-access/auth/sessions";
import type { StaffAccount } from "@/units/rules-access/model/access";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { clock, NOW } from "../helpers";

function setup() {
  const c = clock();
  const store = new InMemoryAccessStore(c.now);
  const access = new InternalAccess({
    store,
    settings: { cookieKey: Buffer.from(newSecretToken(), "base64url"), signedOutPath: "/internal" },
    now: c.now,
  });
  const unit = createRulesAccess({ store: new InMemoryRulesAccessStore(), access, now: c.now });
  const signIn = async (roles: StaffRole[] = ["ops"], displayName = "Synthetic Reviewer") => {
    const account: StaffAccount = {
      staffId: newId("StaffId") as StaffId,
      displayName,
      roles,
      issuer: "https://fake-provider.test",
      subject: `synthetic-${newId("StaffId").slice(4, 14)}`,
      active: true,
      createdAt: NOW.toISOString(),
    };
    store.seedAccount(account);
    const signed = await access.core.signIn(
      { issuer: account.issuer, subject: account.subject, strongSignIn: true },
      { secondFactorAt: c.now().toISOString() },
    );
    if (!signed.ok) throw new Error("sign-in failed");
    return { account, cookie: signed.value.cookie, staffSessionId: signed.value.staffSessionId };
  };
  return { c, store, unit, signIn };
}

describe("resolveStaffSession (CN-IU1)", () => {
  it("answers the staff ID, session ID, display name and roles of a signed-in member", async () => {
    const { unit, signIn } = setup();
    const { account, cookie, staffSessionId } = await signIn(["ops", "domain-admin"]);
    expect(await unit.resolveStaffSession({ staffCookie: cookie })).toEqual({
      ok: true,
      value: {
        staffId: account.staffId,
        staffSessionId,
        displayName: "Synthetic Reviewer",
        roles: ["ops", "domain-admin"],
      },
    });
  });

  it("answers an account with no role, so the page can show No access", async () => {
    const { unit, signIn } = setup();
    const { cookie } = await signIn([]);
    const resolved = await unit.resolveStaffSession({ staffCookie: cookie });
    expect(resolved).toMatchObject({ ok: true, value: { roles: [] } });
  });

  it("answers NOT_SIGNED_IN with no cookie", async () => {
    const { unit } = setup();
    expect(await unit.resolveStaffSession({})).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });

  it("answers NOT_SIGNED_IN for an unknown, tampered or oversized cookie", async () => {
    const { unit, signIn } = setup();
    const { cookie } = await signIn();
    for (const staffCookie of ["not-a-cookie", `${cookie.slice(0, -2)}xx`, "a".repeat(2000), ""]) {
      expect(await unit.resolveStaffSession({ staffCookie })).toMatchObject({
        ok: false,
        error: { code: "NOT_SIGNED_IN" },
      });
    }
  });

  it("answers NOT_SIGNED_IN for garbage input, never throwing", async () => {
    const { unit } = setup();
    for (const input of [undefined, null, 42, { staffCookie: 7 }, { staffCookie: "x", extra: 1 }]) {
      expect(await unit.resolveStaffSession(input as never)).toMatchObject({
        ok: false,
        error: { code: "NOT_SIGNED_IN" },
      });
    }
  });

  it("answers NOT_SIGNED_IN once the session is idle for over 30 minutes, and ends it", async () => {
    const { c, store, unit, signIn } = setup();
    const { cookie, staffSessionId } = await signIn();
    c.advance(SESSION_LIMITS.idleMs + 1);
    expect(await unit.resolveStaffSession({ staffCookie: cookie })).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const session = await store.getSession(staffSessionId);
    expect(session.ok && session.value).toMatchObject({ endReason: "idle" });
  });

  it("answers NOT_SIGNED_IN once the session is 8 hours old, however busy", async () => {
    const { c, store, unit, signIn } = setup();
    const { cookie, staffSessionId } = await signIn();
    for (let t = 0; t < SESSION_LIMITS.maxMs - 20 * 60_000; t += 20 * 60_000) {
      c.advance(20 * 60_000);
      expect((await unit.resolveStaffSession({ staffCookie: cookie })).ok).toBe(true);
    }
    c.advance(20 * 60_000);
    expect(await unit.resolveStaffSession({ staffCookie: cookie })).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const session = await store.getSession(staffSessionId);
    expect(session.ok && session.value).toMatchObject({ endReason: "expired" });
  });

  it("answers NOT_SIGNED_IN for a deactivated account", async () => {
    const { store, unit, signIn } = setup();
    const { account, cookie } = await signIn();
    await store.withAccountsLock((tx) =>
      tx.updateAccount(account.staffId, { active: false, deactivatedAt: NOW.toISOString() }),
    );
    expect(await unit.resolveStaffSession({ staffCookie: cookie })).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
  });

  it("answers STORE_UNAVAILABLE when the session store is down, never NOT_SIGNED_IN", async () => {
    const { store, unit, signIn } = setup();
    const { cookie } = await signIn();
    store.down = true;
    expect(await unit.resolveStaffSession({ staffCookie: cookie })).toEqual({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "the staff session could not be checked" },
    });
  });

  it("answers STORE_UNAVAILABLE when the store throws", async () => {
    const { store, unit, signIn } = setup();
    const { cookie } = await signIn();
    jest.spyOn(store, "findSessionByTokenHash").mockRejectedValueOnce(new Error("socket closed"));
    expect(await unit.resolveStaffSession({ staffCookie: cookie })).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
  });

  it("touches the idle clock, so a guard check keeps the session open", async () => {
    const { c, store, unit, signIn } = setup();
    const { cookie, staffSessionId } = await signIn();
    for (let i = 0; i < 3; i += 1) {
      c.advance(SESSION_LIMITS.idleMs - 60_000);
      expect((await unit.resolveStaffSession({ staffCookie: cookie })).ok).toBe(true);
    }
    const session = await store.getSession(staffSessionId);
    expect(session.ok && session.value && session.value.lastActivityAt).toBe(c.now().toISOString());
  });

  it("writes no access-log entry, allowed or refused", async () => {
    const { store, unit, signIn } = setup();
    const { cookie } = await signIn();
    const before = store.dumpLog().length;
    await unit.resolveStaffSession({ staffCookie: cookie });
    await unit.resolveStaffSession({ staffCookie: "not-a-cookie" });
    await unit.resolveStaffSession({});
    expect(store.dumpLog().length).toBe(before);
  });

  it("is reachable through the container's rules-access entry", async () => {
    const { getContainer, resetContainer } = await import("@/contracts/standins/container");
    resetContainer();
    const answer = await getContainer().rulesAccess.resolveStaffSession({});
    expect(answer).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
  });
});
