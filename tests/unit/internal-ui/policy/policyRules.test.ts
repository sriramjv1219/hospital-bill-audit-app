// internal-ui code-generation Step 13 (NFR7.3, NFR8.1; Infrastructure Design R-01, R-08): each
// header-check rule with a passing and a failing answer.
import {
  base64Of,
  BASELINE_POLICY,
  buildInternalPolicy,
} from "@/units/internal-ui/policy/buildInternalPolicy";
import {
  answerNonce,
  headerValues,
  noCacheHit,
  nonceDiffers,
  nonceIsSixteenBytes,
  nonceOnEveryScript,
  noIndex,
  noStore,
  onePolicyHeader,
  pageAnswerRules,
} from "@/units/internal-ui/policy/policyRules";

const NONCE = base64Of(new Uint8Array(16).fill(3));
const POLICY = buildInternalPolicy(NONCE);
const good = {
  "content-security-policy": [POLICY],
  "cache-control": ["private, no-cache, no-store, max-age=0, must-revalidate"],
  "x-robots-tag": ["noindex, nofollow"],
};
const HTML = `<html><head><script nonce="${NONCE}" src="/_next/a.js"></script></head><body><script nonce="${NONCE}">self.__next_f=[]</script></body></html>`;

describe("onePolicyHeader", () => {
  it("passes exactly one internal policy", () => {
    expect(onePolicyHeader(good)).toEqual({ pass: true });
  });
  it("fails no policy, two internal policies, or another policy", () => {
    expect(onePolicyHeader({}).pass).toBe(false);
    expect(onePolicyHeader({ "content-security-policy": [POLICY, POLICY] }).pass).toBe(false);
    expect(onePolicyHeader({ "content-security-policy": [POLICY, "default-src *"] }).pass).toBe(
      false,
    );
  });
  it("accepts the baseline beside it only on a deployed host", () => {
    const both = { "content-security-policy": [POLICY, BASELINE_POLICY] };
    expect(onePolicyHeader(both).pass).toBe(false);
    expect(onePolicyHeader(both, { allowBaseline: true }).pass).toBe(true);
    const merged = { "content-security-policy": [`${POLICY}, ${BASELINE_POLICY}`] };
    expect(onePolicyHeader(merged, { allowBaseline: true }).pass).toBe(true);
  });
  it("fails a development policy in production and the reverse", () => {
    const dev = { "content-security-policy": [buildInternalPolicy(NONCE, { development: true })] };
    expect(onePolicyHeader(dev).pass).toBe(false);
    expect(onePolicyHeader(dev, { development: true }).pass).toBe(true);
  });
});

describe("the nonce rules", () => {
  it("reads a 16-byte nonce, and fails a missing or short one", () => {
    expect(answerNonce(good)).toBe(NONCE);
    expect(nonceIsSixteenBytes(NONCE).pass).toBe(true);
    expect(nonceIsSixteenBytes(undefined).pass).toBe(false);
    expect(nonceIsSixteenBytes(base64Of(new Uint8Array(8))).pass).toBe(false);
  });
  it("passes when every script carries the nonce, and fails one without it or with another", () => {
    expect(nonceOnEveryScript(HTML, NONCE).pass).toBe(true);
    const bare = HTML.replace(`<script nonce="${NONCE}">`, "<script>");
    const result = nonceOnEveryScript(bare, NONCE);
    expect(result).toEqual({ pass: false, reason: "1 of 2 scripts carry no nonce or another one" });
    expect(JSON.stringify(result)).not.toContain(NONCE);
    const other = base64Of(new Uint8Array(16).fill(4));
    expect(nonceOnEveryScript(HTML, other).pass).toBe(false);
    expect(nonceOnEveryScript("<html></html>", NONCE).pass).toBe(false);
    expect(nonceOnEveryScript(HTML, undefined).pass).toBe(false);
  });
  it("passes a nonce that changed between loads, and fails one that did not", () => {
    expect(nonceDiffers(NONCE, base64Of(new Uint8Array(16).fill(5))).pass).toBe(true);
    expect(nonceDiffers(NONCE, NONCE).pass).toBe(false);
    expect(nonceDiffers(undefined, NONCE).pass).toBe(false);
  });
});

describe("the cache and robots rules", () => {
  it("fails an answer from the prebuilt-page cache", () => {
    expect(noCacheHit(good).pass).toBe(true);
    expect(noCacheHit({ ...good, "x-nextjs-cache": ["HIT"] }).pass).toBe(false);
  });
  it("needs no-store in Cache-Control", () => {
    expect(noStore(good).pass).toBe(true);
    expect(noStore({ "cache-control": ["no-store"] }).pass).toBe(true);
    expect(noStore({ "cache-control": ["private, no-cache"] }).pass).toBe(false);
    expect(noStore({ "cache-control": ["no-storex"] }).pass).toBe(false);
    expect(noStore({}).pass).toBe(false);
  });
  it("needs X-Robots-Tag noindex, nofollow", () => {
    expect(noIndex(good).pass).toBe(true);
    expect(noIndex({ "x-robots-tag": ["noindex"] }).pass).toBe(false);
    expect(noIndex({}).pass).toBe(false);
  });
});

describe("headerValues and pageAnswerRules", () => {
  it("reads Fetch headers and Playwright header arrays, keeping repeats", () => {
    expect(headerValues(new Headers({ "X-Robots-Tag": "noindex, nofollow" }))).toEqual({
      "x-robots-tag": ["noindex, nofollow"],
    });
    expect(
      headerValues([
        { name: "Content-Security-Policy", value: "a" },
        { name: "content-security-policy", value: "b" },
      ]),
    ).toEqual({ "content-security-policy": ["a", "b"] });
  });
  it("passes a good answer and fails a prebuilt one on every rule it breaks", () => {
    expect(pageAnswerRules(good, HTML).every((r) => r.pass)).toBe(true);
    const prebuilt = pageAnswerRules({ "x-nextjs-cache": ["HIT"] }, "<script src=a></script>");
    expect(prebuilt.filter((r) => !r.pass)).toHaveLength(6);
  });
});
