/*
 * The Content Security Policy of the internal pages (internal-ui NFR7.3; security-design section 2;
 * code-generation Step 13). Pure: the same nonce gives the same text, so `proxy.ts`, the per-merge
 * Playwright check and the hourly header check all compare against one definition. No import, so it
 * runs in the proxy, in Jest and in Playwright alike.
 */

/** The bytes of randomness in a nonce: 16, so 128 random bits (NFR7.3; not `randomUUID`'s 122). */
export const NONCE_BYTES = 16;

/** The header that carries the nonce to the page render (the Next.js guide's name). */
export const NONCE_HEADER = "x-nonce";

/** The robots header every internal page answers (Infrastructure Design R-07; no `robots.txt` rule). */
export const ROBOTS_HEADER_VALUE = "noindex, nofollow";

/** The baseline policy `next.config.ts` sends on every path. */
export const BASELINE_POLICY = "frame-ancestors 'none'";

/** Whether a nonce is base64 of exactly NONCE_BYTES bytes (24 characters with `==`). */
export function isWellFormedNonce(nonce: string): boolean {
  if (!/^[A-Za-z0-9+/]{22}==$/.test(nonce)) return false;
  return true;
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
    "worker-src 'none'",
  ];
}

/**
 * The policy for one request's nonce. Throws on a malformed nonce, so a bug can never send a policy
 * whose nonce an attacker could guess or that breaks the header.
 */
export function buildInternalPolicy(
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
