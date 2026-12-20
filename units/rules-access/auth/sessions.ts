import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId, newSecretToken } from "@/contracts/server/ids/newId";
import type { StaffAccount, StaffSession } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";
import { SESSION_PURPOSE, seal, sha256Hex, unseal } from "@/units/rules-access/auth/tokens";

/** Session limits (NFR7.5): 30 minutes idle, 8 hours in all; a step-up lasts 10 minutes. */
export const SESSION_LIMITS = {
  idleMs: 30 * 60_000,
  maxMs: 8 * 3_600_000,
  stepUpMs: 10 * 60_000,
} as const;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A session the request may act through, and the account behind it. */
export interface ActiveSession {
  readonly session: StaffSession;
  readonly account: StaffAccount;
}

/**
 * [SessionStore] (security-design.md section 2; BR9.2): the cookie `hbc_staff` holds a 256-bit random
 * token sealed with an HMAC; the store keeps only the token's SHA-256 and a separate non-secret record
 * ID, which is the only one that may appear in the access log. A request is accepted only when the hash
 * matches an unended session under 30 minutes idle and 8 hours old whose account is active.
 */
export class SessionService {
  constructor(
    private readonly store: AccessStore,
    private readonly key: Buffer,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** A new record ID, made before the sign-in entry so the entry can name it (BR9.1, BR11.5). */
  newSessionId(): StaffSessionId {
    return newId("StaffSessionId");
  }

  /** Writes a new session and answers the sealed cookie value; the token itself is never stored. */
  async open(
    staffSessionId: StaffSessionId,
    staffId: StaffId,
    secondFactorAt?: string,
  ): Promise<Result<{ session: StaffSession; cookie: string }>> {
    const token = newSecretToken();
    const started = this.now();
    const session: StaffSession = {
      staffSessionId,
      tokenHash: sha256Hex(token),
      staffId,
      startedAt: started.toISOString(),
      lastActivityAt: started.toISOString(),
      expiresAt: new Date(started.getTime() + SESSION_LIMITS.maxMs).toISOString(),
      ...(secondFactorAt ? { lastSecondFactorAt: secondFactorAt } : {}),
    };
    const written = await this.store.createSession(session);
    if (!written.ok) return written;
    return ok({ session, cookie: seal(this.key, SESSION_PURPOSE, token) });
  }

  /** The token hash inside a cookie value whose seal matches, or `undefined`. */
  tokenHashOf(cookie: string | undefined): string | undefined {
    const token = unseal(this.key, SESSION_PURPOSE, cookie);
    return token && TOKEN.test(token) ? sha256Hex(token) : undefined;
  }

  /**
   * The session behind a cookie value, or `NOT_SIGNED_IN` (BR9.8). An idle or expired session is ended
   * with its reason on the way; an inactive account's open session is ended as `deactivated`. When
   * `touch` is set the last-activity time moves.
   */
  async resolve(cookie: string | undefined, touch = true): Promise<Result<ActiveSession>> {
    const hash = this.tokenHashOf(cookie);
    if (!hash) return fail("NOT_SIGNED_IN", "no valid staff session");
    const found = await this.store.findSessionByTokenHash(hash);
    if (!found.ok) return found;
    if (!found.value) return fail("NOT_SIGNED_IN", "no valid staff session");
    const active = await this.ensureActive(found.value);
    if (!active.ok) return active;
    if (touch) {
      const touched = await this.store.touchSession(
        found.value.staffSessionId,
        this.now().toISOString(),
      );
      if (!touched.ok) return touched;
    }
    return active;
  }

  /** The session named by a C13 caller, checked to be open, live and the caller's own (NFR7.5). */
  async check(staffId: StaffId, staffSessionId: StaffSessionId): Promise<Result<ActiveSession>> {
    const found = await this.store.getSession(staffSessionId);
    if (!found.ok) return found;
    if (!found.value || found.value.staffId !== staffId)
      return fail("NOT_SIGNED_IN", "no valid staff session");
    return this.ensureActive(found.value);
  }

  /**
   * Whether the session proved a second factor in the last 10 minutes (NFR7.5), or within the
   * shorter `withinMs` a caller asks for (CN-TQ5; change note CN-43). A longer window is capped at
   * the 10 minutes, so no caller can widen step-up.
   */
  hasFreshSecondFactor(session: StaffSession, withinMs: number = SESSION_LIMITS.stepUpMs): boolean {
    if (!session.lastSecondFactorAt) return false;
    const limit = Math.min(withinMs, SESSION_LIMITS.stepUpMs);
    const age = this.now().getTime() - Date.parse(session.lastSecondFactorAt);
    return age >= -60_000 && age <= limit;
  }

  /** Ends a session; answers whether it was open. */
  end(staffSessionId: StaffSessionId, reason: "signed-out" | "replaced"): Promise<Result<boolean>> {
    return this.store.endSession(staffSessionId, reason, this.now().toISOString());
  }

  private async ensureActive(session: StaffSession): Promise<Result<ActiveSession>> {
    if (session.endedAt) return fail("NOT_SIGNED_IN", "the session has ended");
    const now = this.now().getTime();
    const at = new Date(now).toISOString();
    const reason =
      now >= Date.parse(session.expiresAt)
        ? "expired"
        : now - Date.parse(session.lastActivityAt) > SESSION_LIMITS.idleMs
          ? "idle"
          : undefined;
    if (reason) {
      const ended = await this.store.endSession(session.staffSessionId, reason, at);
      if (!ended.ok) return ended;
      return fail("NOT_SIGNED_IN", "the session has ended");
    }
    const account = await this.store.getAccount(session.staffId);
    if (!account.ok) return account;
    if (!account.value || !account.value.active) {
      const ended = await this.store.endSession(session.staffSessionId, "deactivated", at);
      if (!ended.ok) return ended;
      return fail("NOT_SIGNED_IN", "the account is not active");
    }
    return ok({ session, account: account.value });
  }
}
