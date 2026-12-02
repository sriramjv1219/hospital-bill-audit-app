// Shared set-up for the internal-access tests (plan Step 18): an in-memory access store, internal
// access wired to the in-process fake provider, synthetic accounts, and a browser-like sign-in.
// Synthetic data only: every name and subject is invented.
import type { StaffId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { newId, newSecretToken } from "@/contracts/server/ids/newId";
import { readStaffAuthSettings } from "@/units/rules-access/auth/config";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import type { StaffAccount } from "@/units/rules-access/model/access";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { FakeProvider } from "../../../fixtures/synthetic/rules-access/fakeProvider";

export const SITE = "http://localhost:3000";

/** A movable clock that starts at the real time (the fake provider's tokens use the real clock). */
export function liveClock() {
  let offset = 0;
  return {
    now: () => new Date(Date.now() + offset),
    advance: (ms: number) => void (offset += ms),
  };
}

export interface AuthHarness {
  readonly provider: FakeProvider;
  readonly store: InMemoryAccessStore;
  readonly access: InternalAccess;
  readonly clock: ReturnType<typeof liveClock>;
  /** Adds an active (or inactive) account with these roles and an invented subject. */
  account(roles: StaffRole[], options?: { active?: boolean; name?: string }): StaffAccount;
  /** Starts a sign-in, lets the fake provider answer, and finishes the callback. */
  signIn(
    subject: string,
    options?: { sessionCookie?: string; returnTo?: string; address?: string },
  ): ReturnType<InternalAccess["completeCallback"]>;
  /** Starts a step-up from `cookie`, lets the provider answer as `subject`, and finishes it. */
  stepUp(cookie: string, subject: string): ReturnType<InternalAccess["completeCallback"]>;
}

export function authHarness(
  options: { clientSecret?: string; env?: Record<string, string> } = {},
): AuthHarness {
  const provider = new FakeProvider();
  const clock = liveClock();
  const store = new InMemoryAccessStore(clock.now);
  const settings = readStaffAuthSettings(
    {
      STAFF_OIDC_ISSUER: provider.issuer,
      STAFF_OIDC_CLIENT_ID: provider.clientId,
      STAFF_COOKIE_KEY: newSecretToken(),
      ...(options.clientSecret ? { STAFF_OIDC_CLIENT_SECRET: options.clientSecret } : {}),
      ...options.env,
    },
    "test",
    SITE,
  );
  if (!settings.ok) throw new Error(`settings refused: ${settings.error.reason}`);
  const access = new InternalAccess({
    store,
    settings: settings.value,
    now: clock.now,
    fetch: provider.fetch,
  });
  let counter = 0;
  const harness: AuthHarness = {
    provider,
    store,
    access,
    clock,
    account(roles, opts = {}) {
      counter += 1;
      const active = opts.active ?? true;
      const account: StaffAccount = {
        staffId: newId("StaffId") as StaffId,
        displayName: opts.name ?? `Synthetic Staff ${counter}`,
        roles,
        issuer: provider.issuer,
        subject: `synthetic-subject-${counter}-${newId("StaffId").slice(4, 12)}`,
        active,
        createdAt: clock.now().toISOString(),
        ...(active ? {} : { deactivatedAt: clock.now().toISOString() }),
      };
      if (!store.seedAccount(account)) throw new Error("seed refused");
      return account;
    },
    async signIn(subject, opts = {}) {
      const started = await access.beginSignIn(opts.returnTo ?? null);
      if (!started.ok) return started;
      provider.next = { ...provider.next, subject };
      const callback = provider.authorize(started.value.redirect);
      return access.completeCallback({
        callback,
        loginCookie: started.value.loginCookie,
        sessionCookie: opts.sessionCookie,
        clientAddress: opts.address ?? "198.51.100.7",
      });
    },
    async stepUp(cookie, subject) {
      const started = await access.beginStepUp(cookie, null);
      if (!started.ok) return started;
      provider.next = { ...provider.next, subject };
      const callback = provider.authorize(started.value.redirect);
      return access.completeCallback({
        callback,
        loginCookie: started.value.loginCookie,
        sessionCookie: cookie,
        clientAddress: "198.51.100.7",
      });
    },
  };
  return harness;
}

/** The sealed cookie of a successful sign-in, or a thrown error. */
export function cookieOf(result: Awaited<ReturnType<InternalAccess["completeCallback"]>>): string {
  if (!result.ok || !result.value.cookie)
    throw new Error(`no cookie: ${result.ok ? "none" : result.error.code}`);
  return result.value.cookie;
}
