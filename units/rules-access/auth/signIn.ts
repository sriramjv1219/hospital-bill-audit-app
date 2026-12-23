import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { AccessLogWriter } from "@/units/rules-access/accesslog/entries";
import type { RateLimiter } from "@/units/rules-access/accesslog/rateLimit";
import type { ActiveSession, SessionService } from "@/units/rules-access/auth/sessions";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** The identity the provider's callback verified (C13 SignInInput.verifiedIdentity). */
export interface VerifiedIdentity {
  readonly issuer: string;
  readonly subject: string;
  /** True only when the signature, issuer, audience, nonce, `amr` and `auth_time` checks all passed. */
  readonly strongSignIn: boolean;
  /**
   * False when the token's `amr` named no second factor (internal-ui W2 step 2; CN-IU11), so the
   * sign-in page can say the second step is needed. Absent is treated as unknown.
   */
  readonly secondFactorUsed?: boolean;
}

/** The refusal reason of a known, active account that skipped its second factor (CN-IU11). */
export const SECOND_STEP_REASON = "the second factor was not used";

/** What a successful sign-in answers; `cookie` is the sealed `hbc_staff` value and never leaves the route. */
export interface SignedIn {
  readonly staffId: StaffId;
  readonly staffSessionId: StaffSessionId;
  readonly roles: StaffRole[];
  readonly cookie: string;
}

/** Options of one sign-in. */
export interface SignInOptions {
  /** When the second factor was proved (the ID token's `auth_time`); a sign-in needs one (NFR7.2). */
  readonly secondFactorAt?: string;
  /** The session this browser already had, ended as `replaced` once the new one exists. */
  readonly replacing?: StaffSessionId;
  /** The client address, for the cap of 100 logged refusals a day (NFR7.8); never stored raw. */
  readonly clientAddress?: string;
}

/**
 * The sign-in, step-up and sign-out rules (BR9.1, BR9.2; security-design.md sections 1 and 2),
 * independent of how the provider was asked. The sign-in entry is written before the session exists
 * and a sign-in whose entry cannot be written is refused; a refused sign-in is refused whether or not
 * its entry can be written.
 */
export class SignInCore {
  constructor(
    private readonly store: AccessStore,
    private readonly sessions: SessionService,
    private readonly writer: AccessLogWriter,
    private readonly limiter: RateLimiter,
  ) {}

  async signIn(identity: VerifiedIdentity, options: SignInOptions = {}): Promise<Result<SignedIn>> {
    const found = await this.store.findAccountByIdentity(identity.issuer, identity.subject);
    if (!found.ok) return found;
    const account = found.value;
    if (!identity.strongSignIn || !account || !account.active) {
      await this.recordRefusal(account?.staffId, options.clientAddress);
      const secondStep = account?.active === true && identity.secondFactorUsed === false;
      return fail("NOT_SIGNED_IN", secondStep ? SECOND_STEP_REASON : "the sign-in was refused");
    }
    const staffSessionId = this.sessions.newSessionId();
    const logged = await this.writer.write({
      staffId: account.staffId,
      action: "sign-in",
      targetType: "staff-session",
      targetId: staffSessionId,
      outcome: "allowed",
      channel: "web",
    });
    if (!logged.ok) return logged;
    const opened = await this.sessions.open(
      staffSessionId,
      account.staffId,
      options.secondFactorAt,
    );
    if (!opened.ok) {
      await this.writer.write({
        staffId: account.staffId,
        action: "sign-in-refused",
        targetType: "staff-session",
        outcome: "denied",
        channel: "web",
      });
      return fail("INTERNAL", "the session could not be made");
    }
    if (options.replacing && options.replacing !== staffSessionId) {
      await this.sessions.end(options.replacing, "replaced");
    }
    log("auth.sign-in", { staffId: account.staffId });
    return ok({
      staffId: account.staffId,
      staffSessionId,
      roles: [...account.roles],
      cookie: opened.value.cookie,
    });
  }

  /**
   * A step-up on the current session (NFR7.5): the identity must be the session account's own, then
   * only `lastSecondFactorAt` moves; no new session or token is made. A different person's second
   * factor is refused and logged as `sign-in-refused`.
   */
  async stepUp(
    active: ActiveSession,
    identity: VerifiedIdentity,
    secondFactorAt: string,
  ): Promise<Result<void>> {
    const own =
      identity.issuer === active.account.issuer && identity.subject === active.account.subject;
    if (!identity.strongSignIn || !own) {
      await this.writer.write({
        staffId: active.account.staffId,
        action: "sign-in-refused",
        targetType: "staff-session",
        outcome: "denied",
        channel: "web",
      });
      log("auth.sign-in.refused", { staffId: active.account.staffId });
      return fail("NOT_SIGNED_IN", "the step-up was refused");
    }
    const set = await this.store.setSecondFactor(active.session.staffSessionId, secondFactorAt);
    if (!set.ok) return set;
    log("auth.step-up", { staffId: active.account.staffId });
    return okVoid();
  }

  /** Ends the session and logs the sign-out (BR9.2). An unknown or ended session is already signed out. */
  async signOut(staffSessionId: StaffSessionId): Promise<Result<void>> {
    const found = await this.store.getSession(staffSessionId);
    if (!found.ok) return found;
    if (!found.value || found.value.endedAt) return okVoid();
    // The session ends first: a log store that is down must not keep a session open.
    const ended = await this.sessions.end(staffSessionId, "signed-out");
    if (!ended.ok) return ended;
    if (!ended.value) return okVoid();
    log("auth.sign-out", { staffId: found.value.staffId });
    const logged = await this.writer.write({
      staffId: found.value.staffId,
      action: "sign-out",
      targetType: "staff-session",
      targetId: staffSessionId,
      outcome: "allowed",
      channel: "web",
    });
    return logged.ok ? okVoid() : logged;
  }

  /**
   * Logs a refused sign-in (BR11.6); one with no matching account, or one whose provider checks failed,
   * at most 100 times a day per client address (NFR7.8). A failed write never changes the refusal.
   */
  async recordRefusal(staffId: StaffId | undefined, clientAddress: string | undefined) {
    log("auth.sign-in.refused", staffId ? { staffId } : {});
    if (!staffId) {
      const counted = await this.limiter.hit("refused", clientAddress ?? "unknown");
      if (!counted.ok || !counted.value.allowed) return;
    }
    await this.writer.write({
      ...(staffId ? { staffId } : {}),
      action: "sign-in-refused",
      targetType: "staff-session",
      outcome: "denied",
      channel: "web",
    });
  }
}
