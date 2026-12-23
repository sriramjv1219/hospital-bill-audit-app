import { NextResponse, type NextRequest } from "next/server";
import {
  base64Of,
  buildInternalPolicy,
  NONCE_BYTES,
  NONCE_HEADER,
  ROBOTS_HEADER_VALUE,
} from "@/units/internal-ui/policy/buildInternalPolicy";

/*
 * The internal pages' proxy (internal-ui NFR7.3; security-design section 2; code-generation Step
 * 13). For each internal page request it makes a fresh nonce from 16 random bytes, sets the policy
 * and `x-nonce` on the forwarded request headers (so Next.js puts the nonce on every framework
 * script while rendering) and the same policy and `X-Robots-Tag: noindex, nofollow` on the answer.
 * The API under `/internal/api/`, the static files and the family pages are not matched: they keep
 * the policies they send today. No `robots.txt` rule is added (Infrastructure Design R-07).
 */

/** A fresh nonce: 16 random bytes, base64 (24 characters). */
export function newNonce(): string {
  return base64Of(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));
}

export function proxy(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const policy = buildInternalPolicy(nonce, {
    development: process.env.NODE_ENV === "development",
  });
  const forwarded = new Headers(request.headers);
  forwarded.set(NONCE_HEADER, nonce);
  forwarded.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("X-Robots-Tag", ROBOTS_HEADER_VALUE);
  return response;
}

/**
 * The home page at exactly `/internal`, and every internal page but the API (checked through Next's
 * own matcher compiler in tests/unit/internal-ui/proxy/matcher.test.ts).
 */
export const config = {
  matcher: ["/internal", "/internal/((?!api/).*)"],
};
