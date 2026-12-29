// family-ui code generation Step 3 (CN-FU9; NFR7.3; security design section 3): the shared page
// policy builder, moved from internal-ui, with each directive and the nonce rules.
import {
  base64Of,
  BASELINE_POLICY,
  buildPagePolicy,
  isWellFormedNonce,
  NONCE_BYTES,
  NONCE_HEADER,
  nonceOf,
  policyShape,
} from "@/contracts/shared/security/pagePolicy";
import { buildInternalPolicy } from "@/units/internal-ui/policy/buildInternalPolicy";

const NONCE = base64Of(new Uint8Array(NONCE_BYTES).fill(7));

const directivesOf = (policy: string): Map<string, string> =>
  new Map(
    policy.split("; ").map((d) => {
      const [name, ...rest] = d.split(" ");
      return [name!, rest.join(" ")];
    }),
  );

describe("buildPagePolicy", () => {
  const directives = directivesOf(buildPagePolicy(NONCE));

  it.each([
    ["default-src", "'self'"],
    ["script-src", `'self' 'nonce-${NONCE}' 'strict-dynamic'`],
    ["style-src", `'self' 'nonce-${NONCE}'`],
    ["style-src-attr", "'unsafe-inline'"],
    ["img-src", "'self' blob:"],
    ["font-src", "'self'"],
    ["connect-src", "'self'"],
    ["form-action", "'self'"],
    ["object-src", "'none'"],
    ["base-uri", "'none'"],
    ["frame-ancestors", "'none'"],
    ["frame-src", "'none'"],
    ["worker-src", "'none'"],
  ])("sets %s to %s", (name, value) => {
    expect(directives.get(name)).toBe(value);
  });

  it("has exactly the thirteen directives, in a fixed order", () => {
    expect([...directives.keys()]).toHaveLength(13);
    expect(buildPagePolicy(NONCE)).toBe(buildPagePolicy(NONCE));
  });

  it("adds 'unsafe-eval' to script-src in development only", () => {
    expect(buildPagePolicy(NONCE)).not.toContain("'unsafe-eval'");
    expect(directivesOf(buildPagePolicy(NONCE, { development: true })).get("script-src")).toBe(
      `'self' 'nonce-${NONCE}' 'strict-dynamic' 'unsafe-eval'`,
    );
    expect(buildPagePolicy(NONCE, { development: false })).toBe(buildPagePolicy(NONCE));
  });

  it("refuses a malformed nonce", () => {
    expect(() => buildPagePolicy("short")).toThrow("16 bytes");
    expect(() => buildPagePolicy(base64Of(new Uint8Array(8)))).toThrow();
    expect(() => buildPagePolicy(`${NONCE}'; script-src *`)).toThrow();
  });

  it("is the same string as buildInternalPolicy for one nonce", () => {
    expect(buildInternalPolicy(NONCE)).toBe(buildPagePolicy(NONCE));
    expect(buildInternalPolicy(NONCE, { development: true })).toBe(
      buildPagePolicy(NONCE, { development: true }),
    );
  });
});

describe("the nonce helpers", () => {
  it("accepts only base64 of 16 bytes", () => {
    expect(isWellFormedNonce(NONCE)).toBe(true);
    expect(isWellFormedNonce(base64Of(crypto.getRandomValues(new Uint8Array(16))))).toBe(true);
    expect(isWellFormedNonce(base64Of(new Uint8Array(15)))).toBe(false);
    expect(isWellFormedNonce(base64Of(new Uint8Array(17)))).toBe(false);
    expect(isWellFormedNonce("")).toBe(false);
  });

  it("encodes bytes as standard base64", () => {
    expect(base64Of(new Uint8Array([0, 1, 2, 250]))).toBe(
      Buffer.from([0, 1, 2, 250]).toString("base64"),
    );
  });

  it("reads the nonce of a policy, or nothing", () => {
    expect(nonceOf(buildPagePolicy(NONCE))).toBe(NONCE);
    expect(nonceOf(BASELINE_POLICY)).toBeUndefined();
  });

  it("gives two policies with different nonces the same shape", () => {
    const other = base64Of(new Uint8Array(16).fill(9));
    expect(policyShape(buildPagePolicy(NONCE))).toBe(policyShape(buildPagePolicy(other)));
    expect(policyShape(buildPagePolicy(NONCE))).not.toContain(NONCE);
  });

  it("names the header and the baseline", () => {
    expect(NONCE_HEADER).toBe("x-nonce");
    expect(BASELINE_POLICY).toBe("frame-ancestors 'none'");
  });
});
