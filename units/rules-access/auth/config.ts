import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile, ConfigEnv } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { newSecretToken } from "@/contracts/server/ids/newId";

/** The identity provider the staff sign in with (NFR7.2; security-design.md section 1). */
export interface OidcSettings {
  readonly issuer: URL;
  readonly clientId: string;
  /** From the platform's secret store; absent for a public client, which PKCE then protects alone. */
  readonly clientSecret?: string;
  /** The registered callback address, the same for sign-in and step-up. */
  readonly redirectUri: string;
  /** The `amr` values that show a second factor; at least one must be present (NFR7.2). */
  readonly secondFactorAmr: readonly string[];
  /** Plain-HTTP provider addresses, for the local fake provider only; never in the launch profile. */
  readonly allowHttp: boolean;
}

/** Everything internal access reads at start-up. */
export interface StaffAuthSettings {
  /** Absent when no provider is configured: every internal route then answers NOT_SIGNED_IN. */
  readonly oidc?: OidcSettings;
  /** The HMAC key of both staff cookies and the counter keys, at least 32 bytes (secret store). */
  readonly cookieKey: Buffer;
  /** The one forwarding header the host sets with the client address (Infrastructure Design). */
  readonly clientAddressHeader?: string;
  /**
   * True in the launch profile (NFR7.11; review R-02): a sign-in-limited request whose client address
   * cannot be read from {@link clientAddressHeader} is refused, never counted in one shared bucket.
   */
  readonly requireClientAddress?: boolean;
  /** Where sign-out sends the browser after the provider's end-session page, if any. */
  readonly signedOutPath: string;
}

const HEADER_NAME = /^[a-z0-9-]{1,64}$/;

/**
 * Reads the staff sign-in settings (security-design.md section 7). The client secret and the cookie key
 * are secrets that the platform's secret store places in the environment; nothing is committed and
 * `.env.example` holds placeholders only. In the launch profile a configured provider needs a cookie
 * key of its own and HTTPS; outside it, a missing key is replaced by a throwaway one per process, so
 * the skeleton and the tests never need a real secret. The launch profile also needs
 * `STAFF_CLIENT_ADDRESS_HEADER`, and sets `requireClientAddress`, so the internal boundary refuses a
 * sign-in-limited request whose header is missing or unreadable instead of counting it in the shared
 * bucket: the sign-in rate limit is always per client address. The other profiles keep the shared
 * fallback bucket.
 */
export function readStaffAuthSettings(
  env: ConfigEnv,
  profile: BuildProfile,
  siteOrigin: string,
): Result<StaffAuthSettings> {
  const issuerText = env.STAFF_OIDC_ISSUER;
  const launch = profile === "launch";
  let cookieKey: Buffer;
  if (env.STAFF_COOKIE_KEY) {
    cookieKey = Buffer.from(env.STAFF_COOKIE_KEY, "base64url");
    if (cookieKey.length < 32)
      return fail("VALIDATION_FAILED", "STAFF_COOKIE_KEY must be at least 32 bytes");
  } else if (launch && issuerText) {
    return fail("VALIDATION_FAILED", "STAFF_COOKIE_KEY must be set in the launch profile");
  } else {
    cookieKey = Buffer.from(newSecretToken(), "base64url");
  }
  const header = env.STAFF_CLIENT_ADDRESS_HEADER?.toLowerCase();
  if (header !== undefined && header !== "" && !HEADER_NAME.test(header))
    return fail("VALIDATION_FAILED", "STAFF_CLIENT_ADDRESS_HEADER is not a header name");
  // The launch profile never falls back to one shared sign-in rate-limit bucket (NFR7.11; Bolt 12
  // choice 1): the host's client-address header must be named, or the app refuses to start.
  if (launch && !header)
    return fail(
      "VALIDATION_FAILED",
      "STAFF_CLIENT_ADDRESS_HEADER must be set in the launch profile",
    );
  const base = {
    cookieKey,
    ...(header ? { clientAddressHeader: header } : {}),
    ...(launch ? { requireClientAddress: true } : {}),
    signedOutPath: "/internal",
  };
  if (!issuerText) return ok(base);

  let issuer: URL;
  try {
    issuer = new URL(issuerText);
  } catch {
    return fail("VALIDATION_FAILED", "STAFF_OIDC_ISSUER is not an address");
  }
  const allowHttp = env.STAFF_OIDC_ALLOW_HTTP === "1";
  if (allowHttp && launch)
    return fail(
      "VALIDATION_FAILED",
      "STAFF_OIDC_ALLOW_HTTP is never allowed in the launch profile",
    );
  if (issuer.protocol !== "https:" && !(allowHttp && issuer.protocol === "http:"))
    return fail("VALIDATION_FAILED", "STAFF_OIDC_ISSUER must use https");
  const clientId = env.STAFF_OIDC_CLIENT_ID;
  if (!clientId) return fail("VALIDATION_FAILED", "STAFF_OIDC_CLIENT_ID must be set");
  const redirectUri = env.STAFF_OIDC_REDIRECT_URI || `${siteOrigin}/internal/api/auth/callback`;
  const amr = (env.STAFF_OIDC_SECOND_FACTOR_AMR || "mfa")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
  if (amr.length === 0)
    return fail("VALIDATION_FAILED", "STAFF_OIDC_SECOND_FACTOR_AMR names no value");
  return ok({
    ...base,
    oidc: {
      issuer,
      clientId,
      ...(env.STAFF_OIDC_CLIENT_SECRET ? { clientSecret: env.STAFF_OIDC_CLIENT_SECRET } : {}),
      redirectUri,
      secondFactorAmr: amr,
      allowHttp,
    },
  });
}
