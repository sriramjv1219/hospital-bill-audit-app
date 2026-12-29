// family-ui code generation Step 3 (CN-FU9; NFR7.3, NFR8.2; security design sections 3 and 5): the
// shared answer rules, one passing and one failing answer per rule.
import {
  answerNonce,
  familyPageAnswerRules,
  headerValues,
  noCacheHit,
  nonceDiffers,
  nonceIsSixteenBytes,
  nonceOnEveryScript,
  noRobotsTag,
  noStore,
  onePolicyHeader,
} from "@/contracts/shared/security/pageAnswerRules";
import { base64Of, BASELINE_POLICY, buildPagePolicy } from "@/contracts/shared/security/pagePolicy";

const NONCE = base64Of(new Uint8Array(16).fill(5));
const POLICY = buildPagePolicy(NONCE);
const good = {
  "content-security-policy": [POLICY],
  "cache-control": ["private, no-cache, no-store, max-age=0, must-revalidate"],
};
const HTML = `<html><head><script nonce="${NONCE}" src="/_next/a.js"></script></head><body><script nonce="${NONCE}">self.__next_f=[]</script></body></html>`;

describe("onePolicyHeader", () => {
  it("passes exactly one page policy", () => {
    expect(onePolicyHeader(good)).toEqual({ pass: true });
  });
  it("fails no policy, two page policies or another policy", () => {
    expect(onePolicyHeader({}).pass).toBe(false);
    expect(onePolicyHeader({ "content-security-policy": [POLICY, POLICY] }).pass).toBe(false);
    expect(onePolicyHeader({ "content-security-policy": [POLICY, "default-src *"] })).toEqual({
      pass: false,
      reason: "unexpected policy header: default-src *",
    });
  });
  it("accepts the baseline beside it with allowBaseline only", () => {
    const both = { "content-security-policy": [POLICY, BASELINE_POLICY] };
    expect(onePolicyHeader(both).pass).toBe(false);
    expect(onePolicyHeader(both, { allowBaseline: true }).pass).toBe(true);
    const merged = { "content-security-policy": [`${POLICY}, ${BASELINE_POLICY}`] };
    expect(onePolicyHeader(merged, { allowBaseline: true }).pass).toBe(true);
    const twoOthers = { "content-security-policy": [POLICY, BASELINE_POLICY, "img-src *"] };
    expect(onePolicyHeader(twoOthers, { allowBaseline: true }).pass).toBe(false);
  });
  it("tells the development policy from the production one", () => {
    const dev = { "content-security-policy": [buildPagePolicy(NONCE, { development: true })] };
    expect(onePolicyHeader(dev).pass).toBe(false);
    expect(onePolicyHeader(dev, { development: true }).pass).toBe(true);
  });
  it("never prints the nonce in a reason", () => {
    const result = onePolicyHeader({ "content-security-policy": [POLICY, POLICY] });
    expect(JSON.stringify(result)).not.toContain(NONCE);
  });
});

describe("the nonce rules", () => {
  it("reads a 16-byte nonce and fails a missing or short one", () => {
    expect(answerNonce(good)).toBe(NONCE);
    expect(answerNonce({})).toBeUndefined();
    expect(nonceIsSixteenBytes(NONCE).pass).toBe(true);
    expect(nonceIsSixteenBytes(undefined).pass).toBe(false);
    expect(nonceIsSixteenBytes(base64Of(new Uint8Array(8))).pass).toBe(false);
  });
  it("passes when every script carries the nonce, and fails otherwise", () => {
    expect(nonceOnEveryScript(HTML, NONCE).pass).toBe(true);
    expect(nonceOnEveryScript(`${HTML}<script src="/x.js"></script>`, NONCE).pass).toBe(false);
    expect(nonceOnEveryScript("<html></html>", NONCE).pass).toBe(false);
    expect(nonceOnEveryScript(HTML, undefined).pass).toBe(false);
    const other = base64Of(new Uint8Array(16).fill(6));
    expect(nonceOnEveryScript(HTML, other).pass).toBe(false);
  });
  it("passes two different nonces and fails the same or a missing one", () => {
    const other = base64Of(new Uint8Array(16).fill(6));
    expect(nonceDiffers(NONCE, other).pass).toBe(true);
    expect(nonceDiffers(NONCE, NONCE).pass).toBe(false);
    expect(nonceDiffers(undefined, NONCE).pass).toBe(false);
  });
});

describe("the cache and robots rules", () => {
  it("noCacheHit fails an x-nextjs-cache header", () => {
    expect(noCacheHit(good).pass).toBe(true);
    expect(noCacheHit({ ...good, "x-nextjs-cache": ["HIT"] }).pass).toBe(false);
  });
  it("noStore needs the no-store token", () => {
    expect(noStore(good).pass).toBe(true);
    expect(noStore({ "cache-control": ["private, max-age=0"] }).pass).toBe(false);
    expect(noStore({ "cache-control": ["no-storeX"] }).pass).toBe(false);
    expect(noStore({}).pass).toBe(false);
  });
  it("noRobotsTag fails any X-Robots-Tag", () => {
    expect(noRobotsTag(good).pass).toBe(true);
    expect(noRobotsTag({ "x-robots-tag": ["noindex, nofollow"] }).pass).toBe(false);
    expect(noRobotsTag({ "x-robots-tag": ["all"] }).pass).toBe(false);
  });
});

describe("headerValues", () => {
  it("reads Fetch headers and Playwright's array, lower-casing names and keeping repeats", () => {
    expect(headerValues(new Headers({ "Cache-Control": "no-store" }))).toEqual({
      "cache-control": ["no-store"],
    });
    expect(
      headerValues([
        { name: "Content-Security-Policy", value: "a" },
        { name: "content-security-policy", value: "b" },
      ]),
    ).toEqual({ "content-security-policy": ["a", "b"] });
  });
});

describe("familyPageAnswerRules", () => {
  it("passes a good family answer on every rule", () => {
    expect(familyPageAnswerRules(good, HTML).every((r) => r.pass)).toBe(true);
    expect(familyPageAnswerRules(good, HTML)).toHaveLength(6);
  });
  it("fails a family answer carrying the internal robots header", () => {
    const results = familyPageAnswerRules({ ...good, "x-robots-tag": ["noindex, nofollow"] }, HTML);
    expect(results.filter((r) => !r.pass)).toHaveLength(1);
  });
  it("fails the strict form with the baseline beside it, and passes allowBaseline", () => {
    const withBaseline = { ...good, "content-security-policy": [POLICY, BASELINE_POLICY] };
    expect(familyPageAnswerRules(withBaseline, HTML).every((r) => r.pass)).toBe(false);
    expect(
      familyPageAnswerRules(withBaseline, HTML, { allowBaseline: true }).every((r) => r.pass),
    ).toBe(true);
  });
  it("fails a prebuilt page with no nonce and a cache hit", () => {
    const prebuilt = {
      "content-security-policy": [BASELINE_POLICY],
      "x-nextjs-cache": ["HIT"],
      "cache-control": ["s-maxage=31536000"],
    };
    const failed = familyPageAnswerRules(prebuilt, "<script src='/a.js'></script>").filter(
      (r) => !r.pass,
    );
    expect(failed).toHaveLength(5);
  });
});
