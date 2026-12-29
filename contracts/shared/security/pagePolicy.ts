/*
 * The Content Security Policy of every page the site draws: the family pages and the internal pages
 * (family-ui NFR7.3; security design section 3; CN-FU9; code generation Step 3). Moved here from
 * `units/internal-ui/policy/buildInternalPolicy.ts`, which now re-exports it, so both page sets use
 * one definition with no new unit dependency. Pure: the same nonce gives the same text, so
 * `proxy.ts`, the per-merge Playwright checks and the hourly header check all compare against one
 * definition. No import at all, so it runs in the proxy, the browser, Jest and Playwright alike.
 */

/** The bytes of randomness in a nonce: 16, so 128 random bits (NFR7.3; not `randomUUID`'s 122). */
export const NONCE_BYTES = 16;

/** The header that carries the nonce to the page render (the Next.js guide's name). */
export const NONCE_HEADER = "x-nonce";

/** The baseline policy `next.config.ts` sends on every path. */
export const BASELINE_POLICY = "frame-ancestors 'none'";

/** Whether a nonce is base64 of exactly NONCE_BYTES bytes (24 characters with `==`). */
export function isWellFormedNonce(nonce: string): boolean {
  return /^[A-Za-z0-9+/]{22}==$/.test(nonce);
}

/** The directives in order; `{nonce}` is replaced, and `'unsafe-eval'` is added in development only. */
function directives(nonce: string, development: boolean): readonly string[] {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    // Style attributes cannot run script; React and the charts set them (NFR7.3).
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    // No worker and no service worker (NFR8.1). Becomes 'self' only with the founder's approval if
    // the PDF worker fallback is ever taken (performance design section 4).
    "worker-src 'none'",
  ];
}

/**
 * The policy for one request's nonce. Throws on a malformed nonce, so a bug can never send a policy
 * whose nonce an attacker could guess or that breaks the header.
 */
export function buildPagePolicy(
  nonce: string,
  options: { readonly development?: boolean } = {},
): string {
  if (!isWellFormedNonce(nonce)) throw new Error("the nonce must be base64 of 16 bytes");
  return directives(nonce, options.development === true).join("; ");
}

/** The policy with its nonce replaced by `{nonce}`, for comparing two answers' policies. */
export function policyShape(policy: string): string {
  return policy.replace(/'nonce-[A-Za-z0-9+/=]*'/g, "'nonce-{nonce}'");
}

/** The nonce a policy carries in its `script-src`, or undefined. */
export function nonceOf(policy: string): string | undefined {
  return /script-src [^;]*'nonce-([A-Za-z0-9+/=]+)'/.exec(policy)?.[1];
}

/** Base64 of the bytes, without Buffer, so it runs in the proxy's runtime and the browser. */
export function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
