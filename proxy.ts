import { NextResponse, type NextRequest } from "next/server";
import {
  base64Of,
  buildPagePolicy,
  NONCE_BYTES,
  NONCE_HEADER,
} from "@/contracts/shared/security/pagePolicy";
import { ROBOTS_HEADER_VALUE } from "@/units/internal-ui/policy/buildInternalPolicy";

/*
 * The pages' proxy (internal-ui NFR7.3; family-ui NFR7.3, NFR8.2; family-ui security design section
 * 4; CN-FU9; family-ui code generation Step 5). It matches the internal pages and the ten family
 * pages. For each matched page request it makes a fresh nonce from 16 random bytes, sets the shared
 * page policy and `x-nonce` on the forwarded request headers (so Next.js puts the nonce on every
 * framework script while rendering) and the same policy on the answer, which replaces the baseline
 * `frame-ancestors 'none'` from `next.config.ts` (the page policy carries that directive itself).
 * Only the internal pages also answer `X-Robots-Tag: noindex, nofollow`; a family page answers none.
 * The API under `/api/` and `/internal/api/`, the static files and unknown addresses are not
 * matched: they keep the policies they send today. No `robots.txt` rule is added (internal-ui
 * Infrastructure Design R-07).
 */

/** A fresh nonce: 16 random bytes, base64 (24 characters). */
export function newNonce(): string {
  return base64Of(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));
}

/** Whether a path is one of the internal pages, which alone answer the robots header. */
export function isInternalPath(pathname: string): boolean {
  return pathname === "/internal" || pathname.startsWith("/internal/");
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const policy = buildPagePolicy(nonce, {
    development: process.env.NODE_ENV === "development",
  });
  const forwarded = new Headers(request.headers);
  forwarded.set(NONCE_HEADER, nonce);
  forwarded.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("Content-Security-Policy", policy);
  if (isInternalPath(request.nextUrl.pathname)) {
    response.headers.set("X-Robots-Tag", ROBOTS_HEADER_VALUE);
  }
  return response;
}

/**
 * The internal home page at exactly `/internal`, every internal page but the API, and the ten family
 * addresses (checked through Next's own matcher compiler in
 * tests/unit/internal-ui/proxy/matcher.test.ts). Plain entries, so prefetches of `/` and `/consent`
 * are matched too (security design section 4).
 */
export const config = {
  matcher: [
    "/internal",
    "/internal/((?!api/).*)",
    "/",
    "/consent",
    "/upload",
    "/progress",
    "/confirm",
    "/finish",
    "/report",
    "/report/lines",
    "/report/desk-summary",
    "/report/letters",
  ],
};
