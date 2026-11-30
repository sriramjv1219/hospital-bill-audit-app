import "server-only";
import type { SessionId } from "@/contracts/types/ids";

/** The family session cookie's name (C1 `sessionCookie`). */
export const SESSION_COOKIE = "hbc_session";

/** The longest cookie value the route layer passes on; a session ID is 26 characters. */
const MAX_COOKIE_VALUE = 64;

/**
 * The attributes C1 fixes for `hbc_session` (NFR7.7; security-design.md section 7):
 * HttpOnly, Secure, SameSite=Lax, path `/`, no `Domain`, and no `Max-Age` or `Expires`,
 * so it lasts for the browser session only. The value is never placed in a URL (US7.9).
 */
const SESSION_COOKIE_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

/** The `Set-Cookie` value that sets the session cookie (NFR7.7). */
export function sessionCookieHeader(sessionId: SessionId): string {
  return `${SESSION_COOKIE}=${sessionId}; ${SESSION_COOKIE_ATTRIBUTES}`;
}

/**
 * The `Set-Cookie` value that clears the session cookie, sent by `DELETE /api/session` and
 * `POST /api/session/finish` (security-design.md section 7).
 */
export function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; ${SESSION_COOKIE_ATTRIBUTES}; Max-Age=0`;
}

/**
 * The `hbc_session` value from a `Cookie` request header, or `undefined` when it is absent,
 * empty or too long to be a session ID. The first occurrence wins.
 */
export function readSessionCookie(cookieHeader: string | null): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(separator + 1).trim();
    return value.length > 0 && value.length <= MAX_COOKIE_VALUE ? value : undefined;
  }
  return undefined;
}
