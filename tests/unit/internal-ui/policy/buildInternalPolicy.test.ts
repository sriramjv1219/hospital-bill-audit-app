// internal-ui code-generation Step 13 (NFR7.3): the internal pages' Content Security Policy text.
import {
  base64Of,
  BASELINE_POLICY,
  buildInternalPolicy,
  isWellFormedNonce,
  nonceOf,
  policyShape,
} from "@/units/internal-ui/policy/buildInternalPolicy";

const NONCE = base64Of(new Uint8Array(16).fill(7));

describe("buildInternalPolicy", () => {
  it("is the NFR7.3 policy, directive by directive, in order", () => {
    expect(buildInternalPolicy(NONCE).split("; ")).toEqual([
      "default-src 'self'",
      `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`,
      `style-src 'self' 'nonce-${NONCE}'`,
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
    ]);
  });

  it("adds 'unsafe-eval' to script-src in development only", () => {
    expect(buildInternalPolicy(NONCE, { development: true })).toContain(
      `'strict-dynamic' 'unsafe-eval'`,
    );
    expect(buildInternalPolicy(NONCE)).not.toContain("unsafe-eval");
  });

  it("never allows inline script, data: images, other hosts or framing", () => {
    const policy = buildInternalPolicy(NONCE);
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(policy).not.toContain("data:");
    expect(policy).not.toMatch(/https?:/);
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it("refuses a malformed nonce", () => {
    for (const bad of ["", "abc", `${NONCE}x`, "AAAA'; script-src *; '==", NONCE.slice(0, 20)]) {
      expect(() => buildInternalPolicy(bad)).toThrow(/16 bytes/);
    }
  });

  it("reads the nonce back and shapes policies for comparison", () => {
    const other = base64Of(new Uint8Array(16).fill(9));
    expect(nonceOf(buildInternalPolicy(NONCE))).toBe(NONCE);
    expect(policyShape(buildInternalPolicy(NONCE))).toBe(policyShape(buildInternalPolicy(other)));
    expect(nonceOf(BASELINE_POLICY)).toBeUndefined();
  });

  it("base64-encodes 16 bytes to a well-formed 24-character nonce", () => {
    const nonce = base64Of(Uint8Array.from({ length: 16 }, (_, i) => i * 13));
    expect(nonce).toHaveLength(24);
    expect(isWellFormedNonce(nonce)).toBe(true);
    expect(Buffer.from(nonce, "base64")).toHaveLength(16);
    expect(isWellFormedNonce(base64Of(new Uint8Array(15)))).toBe(false);
    expect(isWellFormedNonce(base64Of(new Uint8Array(17)))).toBe(false);
  });
});
