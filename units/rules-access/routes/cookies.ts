import "server-only";
import { SESSION_LIMITS } from "@/units/rules-access/auth/sessions";
import { OIDC_LIMITS } from "@/units/rules-access/auth/oidc";

/** The staff session cookie (C2 `staffSession`), separate from the family cookie (NFR7.4). */
export const STAFF_COOKIE = "hbc_staff";

/** The short-lived sign-in cookie holding the sealed state, nonce and PKCE verifier (security-design.md 1). */
export const LOGIN_COOKIE = "hbc_staff_login";

/** The longest value read from either cookie; anything longer is treated as absent. */
const MAX_COOKIE_VALUE = 2048;

/**
 * `hbc_staff`: HttpOnly, Secure, SameSite=Lax, host-only (no `Domain`) and limited to the internal
 * path, so the family pages never receive it (NFR7.4; security-design.md section 2). It lasts no
 * longer than a session may (8 hours); the server ends it sooner when idle.
 */
const STAFF_ATTRIBUTES = "Path=/internal; HttpOnly; Secure; SameSite=Lax";

/** `hbc_staff_login`: the same flags, the sign-in routes' path only, and a 10-minute life. */
const LOGIN_ATTRIBUTES = "Path=/internal/api/auth; HttpOnly; Secure; SameSite=Lax";

/** `Set-Cookie` for a new staff session cookie, for the session's full life (BR9.2; security-design.md 1). */
export function staffCookieHeader(value: string): string {
  return `${STAFF_COOKIE}=${value}; ${STAFF_ATTRIBUTES}; Max-Age=${SESSION_LIMITS.maxMs / 1000}`;
}

/** `Set-Cookie` that clears the staff session cookie (sign-out; BR9.2). */
export function clearStaffCookieHeader(): string {
  return `${STAFF_COOKIE}=; ${STAFF_ATTRIBUTES}; Max-Age=0`;
}

/** `Set-Cookie` for the single-use login values of one sign-in round trip (security-design.md 1). */
export function loginCookieHeader(value: string): string {
  return `${LOGIN_COOKIE}=${value}; ${LOGIN_ATTRIBUTES}; Max-Age=${OIDC_LIMITS.loginLifeMs / 1000}`;
}

/** `Set-Cookie` that clears the login values, whatever the callback's outcome (security-design.md 1). */
export function clearLoginCookieHeader(): string {
  return `${LOGIN_COOKIE}=; ${LOGIN_ATTRIBUTES}; Max-Age=0`;
}

/**
 * One cookie's value from a `Cookie` request header, or `undefined` when absent, empty or too long.
 * The first occurrence wins; the family cookie is never read here (BR9.8).
 */
export function readCookie(cookieHeader: string | null, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value.length > 0 && value.length <= MAX_COOKIE_VALUE ? value : undefined;
  }
  return undefined;
}
