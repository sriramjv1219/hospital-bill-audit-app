import "server-only";
import * as client from "openid-client";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { StaffSessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { log } from "@/contracts/server/log/logger";
import type { OidcSettings } from "@/units/rules-access/auth/config";
import type { VerifiedIdentity } from "@/units/rules-access/auth/signIn";
import { LOGIN_PURPOSE, seal, sha256Hex, unseal } from "@/units/rules-access/auth/tokens";
import type { LoginPurpose } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** Freshness of the provider's `auth_time` (NFR7.2, NFR7.5) and the login cookie's life (NFR7.14). */
export const OIDC_LIMITS = {
  signInMaxAgeSeconds: 300,
  stepUpMaxAgeSeconds: 120,
  loginLifeMs: 10 * 60_000,
  clockToleranceSeconds: 60,
  providerTimeoutSeconds: 10,
} as const;

/**
 * The internal screens a sign-in may return to; never an API route and never another site. Up to
 * four segments of letters, digits, `_` and `-`, so a page with an ID in its path (a check, a change,
 * a test bill's label page) is a return target (CN-IU12); at most 80 characters, the login cookie's
 * limit.
 */
const RETURN_PATH = /^\/internal(\/[A-Za-z0-9_-]{1,64}){0,4}$/;

/** The return path to use: `candidate` when it is one of the internal screens, otherwise the start page. */
export function safeReturnPath(candidate: string | null | undefined): string {
  if (typeof candidate === "string" && candidate.length <= 80 && RETURN_PATH.test(candidate)) {
    if (candidate !== "/internal/api" && !candidate.startsWith("/internal/api/")) return candidate;
  }
  return "/internal";
}

/** The contents of the sealed `hbc_staff_login` cookie: what the callback needs and nothing more. */
const LoginCookie = z.strictObject({
  p: z.enum(["sign-in", "step-up"]),
  s: z.string().min(1).max(128),
  n: z.string().min(1).max(128),
  v: z.string().min(43).max(128),
  r: z.string().max(80),
  sid: ids.StaffSessionId.optional(),
  e: z.int(),
});
type LoginCookie = z.output<typeof LoginCookie>;

/** What a verified callback answers. */
export interface CallbackResult {
  readonly purpose: LoginPurpose;
  readonly returnTo: string;
  /** For a step-up: the session it was started from. */
  readonly staffSessionId?: StaffSessionId;
  readonly identity: VerifiedIdentity;
  /** The ID token's `auth_time`, the moment the second factor was proved. */
  readonly secondFactorAt: string;
}

/**
 * [SignInService] (security-design.md section 1; Q3 A): the only code that talks to the identity
 * provider, through `openid-client`. Authorization code flow with PKCE (S256), `state` and `nonce`; the
 * ID token's signature is checked against the provider's published keys (non-repudiation checks), with
 * issuer, audience, `exp` and `iat` (60 seconds of clock allowance) and `nonce`; then this service
 * checks `amr` for a second factor and `auth_time` (within 5 minutes for a sign-in, 2 for a step-up).
 * A `state` is stored as a hash with a 10-minute life and is used once. Every provider call has 10
 * seconds and is not retried.
 */
export class OidcFlow {
  private configuration?: Promise<client.Configuration>;

  constructor(
    private readonly settings: OidcSettings,
    private readonly store: AccessStore,
    private readonly key: Buffer,
    private readonly now: () => Date = () => new Date(),
    /** Tests route provider calls to the in-process fake provider. */
    private readonly fetchImpl?: client.CustomFetch,
  ) {}

  private config(): Promise<client.Configuration> {
    if (!this.configuration) {
      const metadata: Partial<client.ClientMetadata> = {
        [client.clockTolerance]: OIDC_LIMITS.clockToleranceSeconds,
        ...(this.settings.clientSecret ? { client_secret: this.settings.clientSecret } : {}),
      };
      const auth = this.settings.clientSecret
        ? client.ClientSecretPost(this.settings.clientSecret)
        : client.None();
      const execute = [client.enableNonRepudiationChecks];
      if (this.settings.allowHttp) execute.push(client.allowInsecureRequests);
      this.configuration = client
        .discovery(this.settings.issuer, this.settings.clientId, metadata, auth, {
          execute,
          timeout: OIDC_LIMITS.providerTimeoutSeconds,
          ...(this.fetchImpl ? { [client.customFetch]: this.fetchImpl } : {}),
        })
        .catch((error: unknown) => {
          // Try discovery again on the next sign-in rather than keeping the failure.
          this.configuration = undefined;
          throw error;
        });
    }
    return this.configuration;
  }

  /** Starts a sign-in or a step-up: stores the `state` hash and answers the provider address and the login cookie. */
  async start(
    purpose: LoginPurpose,
    options: { returnTo?: string | null; staffSessionId?: StaffSessionId } = {},
  ): Promise<Result<{ redirect: URL; loginCookie: string }>> {
    if (purpose === "step-up" && !options.staffSessionId)
      return fail("NOT_SIGNED_IN", "a step-up needs a session");
    let config: client.Configuration;
    try {
      config = await this.config();
    } catch {
      log("auth.sign-in.refused", { code: "STORE_UNAVAILABLE" });
      return fail("STORE_UNAVAILABLE", "the sign-in service did not answer");
    }
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    const challenge = await client.calculatePKCECodeChallenge(verifier);
    const created = this.now();
    const expires = new Date(created.getTime() + OIDC_LIMITS.loginLifeMs);
    const saved = await this.store.saveLoginState({
      stateHash: sha256Hex(state),
      purpose,
      ...(options.staffSessionId ? { staffSessionId: options.staffSessionId } : {}),
      createdAt: created.toISOString(),
      expiresAt: expires.toISOString(),
    });
    if (!saved.ok) return saved;
    const parameters: Record<string, string> = {
      redirect_uri: this.settings.redirectUri,
      scope: "openid",
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      nonce,
      ...(purpose === "step-up"
        ? { prompt: "login", max_age: "0" }
        : { max_age: String(OIDC_LIMITS.signInMaxAgeSeconds) }),
    };
    const cookie: LoginCookie = {
      p: purpose,
      s: state,
      n: nonce,
      v: verifier,
      r: safeReturnPath(options.returnTo),
      ...(options.staffSessionId ? { sid: options.staffSessionId } : {}),
      e: expires.getTime(),
    };
    const payload = Buffer.from(JSON.stringify(cookie), "utf8").toString("base64url");
    return ok({
      redirect: client.buildAuthorizationUrl(config, parameters),
      loginCookie: seal(this.key, LOGIN_PURPOSE, payload),
    });
  }

  /**
   * The return page and session of a step-up's sealed login cookie, without using its state, so a
   * refused step-up can send the browser back to its page (internal-ui W3 step 6; CN-IU11). Only a
   * cookie this service sealed answers; the path is checked again as an internal page path.
   */
  stepUpOf(
    loginCookie: string | undefined,
  ): { returnTo: string; staffSessionId: string } | undefined {
    const payload = unseal(this.key, LOGIN_PURPOSE, loginCookie);
    if (!payload) return undefined;
    try {
      const parsed = LoginCookie.safeParse(
        JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
      );
      if (!parsed.success || parsed.data.p !== "step-up" || !parsed.data.sid) return undefined;
      return { returnTo: safeReturnPath(parsed.data.r), staffSessionId: parsed.data.sid };
    } catch {
      return undefined;
    }
  }

  /**
   * Finishes a sign-in or step-up from the provider's callback. Every failure is `NOT_SIGNED_IN`, and
   * the reason names the check only, never a token, a code or a subject (BR12.3).
   */
  async finish(callback: URL, loginCookie: string | undefined): Promise<Result<CallbackResult>> {
    const payload = unseal(this.key, LOGIN_PURPOSE, loginCookie);
    if (!payload) return refuse("login cookie");
    let login: LoginCookie;
    try {
      const parsed = LoginCookie.safeParse(
        JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
      );
      if (!parsed.success) return refuse("login cookie");
      login = parsed.data;
    } catch {
      return refuse("login cookie");
    }
    const now = this.now();
    if (now.getTime() >= login.e) return refuse("login expired");
    if (callback.searchParams.get("state") !== login.s) return refuse("state");
    // Used once, atomically: a second use, even with a captured cookie, finds no row (NFR7.14).
    const taken = await this.store.takeLoginState(sha256Hex(login.s), now.toISOString());
    if (!taken.ok) return taken;
    if (!taken.value) return refuse("state");
    if (taken.value.purpose !== login.p || taken.value.staffSessionId !== login.sid)
      return refuse("state");

    let config: client.Configuration;
    let claims: client.IDToken | undefined;
    try {
      config = await this.config();
      const tokens = await client.authorizationCodeGrant(
        config,
        callback,
        {
          pkceCodeVerifier: login.v,
          expectedState: login.s,
          expectedNonce: login.n,
          idTokenExpected: true,
          maxAge:
            login.p === "step-up"
              ? OIDC_LIMITS.stepUpMaxAgeSeconds
              : OIDC_LIMITS.signInMaxAgeSeconds,
        },
        { redirect_uri: this.settings.redirectUri },
      );
      claims = tokens.claims();
    } catch {
      return refuse("token");
    }
    if (!claims || typeof claims.sub !== "string") return refuse("token");
    const amr = Array.isArray(claims.amr) ? (claims.amr as unknown[]) : [];
    const secondFactor = this.settings.secondFactorAmr.some((v) => amr.includes(v));
    const authTime = typeof claims.auth_time === "number" ? claims.auth_time * 1000 : NaN;
    const limitMs =
      (login.p === "step-up" ? OIDC_LIMITS.stepUpMaxAgeSeconds : OIDC_LIMITS.signInMaxAgeSeconds) *
      1000;
    const age = now.getTime() - authTime;
    const fresh =
      Number.isFinite(authTime) &&
      age <= limitMs &&
      age >= -OIDC_LIMITS.clockToleranceSeconds * 1000;
    return ok({
      purpose: login.p,
      returnTo: login.r,
      ...(login.sid ? { staffSessionId: login.sid } : {}),
      identity: {
        issuer: config.serverMetadata().issuer,
        subject: claims.sub,
        strongSignIn: secondFactor && fresh,
        secondFactorUsed: secondFactor,
      },
      secondFactorAt: Number.isFinite(authTime)
        ? new Date(Math.min(authTime, now.getTime())).toISOString()
        : now.toISOString(),
    });
  }

  /** The provider's end-session address, when it publishes one (security-design.md section 2). */
  async endSessionUrl(postLogoutRedirect: string): Promise<URL | undefined> {
    try {
      const config = await this.config();
      if (!config.serverMetadata().end_session_endpoint) return undefined;
      return client.buildEndSessionUrl(config, {
        post_logout_redirect_uri: postLogoutRedirect,
        client_id: this.settings.clientId,
      });
    } catch {
      return undefined;
    }
  }
}

function refuse(check: string): Result<never> {
  log("auth.sign-in.refused", {});
  return fail("NOT_SIGNED_IN", `the sign-in check failed: ${check}`);
}
