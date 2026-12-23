import "server-only";
import type { CustomFetch } from "openid-client";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { AccessLogWriter, registerAccessLogLabels } from "@/units/rules-access/accesslog/entries";
import { RateLimiter, type RateScope } from "@/units/rules-access/accesslog/rateLimit";
import { AuditRelay, type AuditSink } from "@/units/rules-access/accesslog/relay";
import { RetentionJob } from "@/units/rules-access/accesslog/retention";
import { AccountService } from "@/units/rules-access/auth/accounts";
import type { StaffAuthSettings } from "@/units/rules-access/auth/config";
import { StaffAccessGate } from "@/units/rules-access/auth/gate";
import { OidcFlow } from "@/units/rules-access/auth/oidc";
import { SessionService, type ActiveSession } from "@/units/rules-access/auth/sessions";
import { SignInCore } from "@/units/rules-access/auth/signIn";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** How provider calls are made; tests route them to the in-process fake provider. */
export type ProviderFetch = CustomFetch;

/** What internal access is built with. */
export interface InternalAccessDeps {
  readonly store: AccessStore;
  readonly settings: StaffAuthSettings;
  readonly now?: () => Date;
  /** Tests route provider calls to the in-process fake provider. */
  readonly fetch?: CustomFetch;
  readonly auditSink?: AuditSink;
}

/** The answer of the callback route: the cookie to set (sign-in only) and where to go next. */
export interface CallbackOutcome {
  readonly returnTo: string;
  /** The new `hbc_staff` value after a sign-in; absent after a step-up, which keeps the session. */
  readonly cookie?: string;
  /**
   * True when a step-up of a live session was refused or cancelled (internal-ui W3 step 6): the
   * browser goes back to its page, where the action asks for the step-up again. The session is
   * unchanged and the second factor is not refreshed.
   */
  readonly stepUpRefused?: true;
}

/**
 * Internal access for the rules-access unit (plan Step 17): accounts, sessions, sign-in and step-up,
 * the role gate, the access log with its relay and retention, and the rate limits, wired over one
 * {@link AccessStore}. The route handlers reach it only through these methods; the C13 facade uses the
 * same parts.
 */
export class InternalAccess {
  readonly store: AccessStore;
  readonly writer: AccessLogWriter;
  readonly sessions: SessionService;
  readonly gate: StaffAccessGate;
  readonly accounts: AccountService;
  readonly core: SignInCore;
  readonly limiter: RateLimiter;
  readonly relay: AuditRelay;
  readonly retention: RetentionJob;
  readonly flow?: OidcFlow;
  readonly settings: StaffAuthSettings;

  constructor(deps: InternalAccessDeps) {
    registerAccessLogLabels();
    const now = deps.now ?? (() => new Date());
    this.store = deps.store;
    this.settings = deps.settings;
    this.writer = new AccessLogWriter(deps.store, now);
    this.sessions = new SessionService(deps.store, deps.settings.cookieKey, now);
    this.gate = new StaffAccessGate(deps.store, this.sessions, this.writer);
    this.accounts = new AccountService(deps.store, this.gate, now);
    this.limiter = new RateLimiter(deps.store, deps.settings.cookieKey, now);
    this.core = new SignInCore(deps.store, this.sessions, this.writer, this.limiter);
    this.relay = new AuditRelay(deps.store, deps.auditSink, now);
    this.retention = new RetentionJob(deps.store);
    if (deps.settings.oidc) {
      this.flow = new OidcFlow(
        deps.settings.oidc,
        deps.store,
        deps.settings.cookieKey,
        now,
        deps.fetch,
      );
    }
  }

  /** Counts one request; `RATE_LIMITED` once over the window's limit (NFR7.11). */
  async limit(scope: RateScope, subject: string): Promise<Result<void>> {
    const decision = await this.limiter.hit(scope, subject);
    if (!decision.ok) return decision;
    return decision.value.allowed
      ? ok(undefined)
      : fail("RATE_LIMITED", "too many requests in this window");
  }

  /** The session behind an `hbc_staff` cookie value, or `NOT_SIGNED_IN` (BR9.8). */
  session(cookie: string | undefined, touch = true): Promise<Result<ActiveSession>> {
    return this.sessions.resolve(cookie, touch);
  }

  /** `GET /internal/api/auth/sign-in`: the provider address and the login cookie. */
  beginSignIn(returnTo: string | null): Promise<Result<{ redirect: URL; loginCookie: string }>> {
    if (!this.flow) return Promise.resolve(fail("NOT_SIGNED_IN", "staff sign-in is not set up"));
    return this.flow.start("sign-in", { returnTo });
  }

  /** `GET /internal/api/auth/step-up`: bound to the current session (NFR7.5). */
  async beginStepUp(
    cookie: string | undefined,
    returnTo: string | null,
  ): Promise<Result<{ redirect: URL; loginCookie: string }>> {
    if (!this.flow) return fail("NOT_SIGNED_IN", "staff sign-in is not set up");
    const active = await this.session(cookie);
    if (!active.ok) return active;
    return this.flow.start("step-up", {
      returnTo,
      staffSessionId: active.value.session.staffSessionId,
    });
  }

  /** `GET /internal/api/auth/callback`: finishes a sign-in (new session) or a step-up (same session). */
  async completeCallback(input: {
    callback: URL;
    loginCookie: string | undefined;
    sessionCookie: string | undefined;
    clientAddress: string;
  }): Promise<Result<CallbackOutcome>> {
    if (!this.flow) return fail("NOT_SIGNED_IN", "staff sign-in is not set up");
    const finished = await this.flow.finish(input.callback, input.loginCookie);
    if (!finished.ok) {
      if (finished.error.code === "NOT_SIGNED_IN")
        await this.core.recordRefusal(undefined, input.clientAddress);
      // A refused step-up of the same live session goes back to its page (W3 step 6); anything
      // else, a sign-in or a step-up whose session has ended, goes to the sign-in page (CN-IU11).
      const stepUp = this.flow.stepUpOf(input.loginCookie);
      if (stepUp) {
        const active = await this.session(input.sessionCookie, false);
        if (active.ok && active.value.session.staffSessionId === stepUp.staffSessionId)
          return ok({ returnTo: stepUp.returnTo, stepUpRefused: true });
      }
      return finished;
    }
    const result = finished.value;
    if (result.purpose === "step-up") {
      const active = await this.session(input.sessionCookie);
      if (!active.ok) return active;
      if (active.value.session.staffSessionId !== result.staffSessionId)
        return fail("NOT_SIGNED_IN", "the step-up belongs to another session");
      const stepped = await this.core.stepUp(active.value, result.identity, result.secondFactorAt);
      return stepped.ok ? ok({ returnTo: result.returnTo }) : stepped;
    }
    const previous = this.sessions.tokenHashOf(input.sessionCookie)
      ? await this.session(input.sessionCookie, false)
      : undefined;
    const signedIn = await this.core.signIn(result.identity, {
      secondFactorAt: result.secondFactorAt,
      clientAddress: input.clientAddress,
      ...(previous?.ok ? { replacing: previous.value.session.staffSessionId } : {}),
    });
    if (!signedIn.ok) return signedIn;
    return ok({ returnTo: result.returnTo, cookie: signedIn.value.cookie });
  }

  /** `POST /internal/api/auth/sign-out`: ends the session; answers the provider's end-session address if any. */
  async signOut(
    cookie: string | undefined,
    postLogoutRedirect: string,
  ): Promise<Result<URL | undefined>> {
    const active = await this.session(cookie, false);
    if (active.ok) {
      const ended = await this.core.signOut(active.value.session.staffSessionId);
      if (!ended.ok) return ended;
    }
    return ok(this.flow ? await this.flow.endSessionUrl(postLogoutRedirect) : undefined);
  }
}
