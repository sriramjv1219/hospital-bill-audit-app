import {
  BASELINE_POLICY,
  buildPagePolicy,
  isWellFormedNonce,
  nonceOf,
  policyShape,
} from "@/contracts/shared/security/pagePolicy";

/*
 * The checks of one page's answer, shared by the family pages and the internal pages (family-ui
 * NFR7.3, NFR8.2; security design sections 3 and 5; CN-FU9; code generation Step 3). Moved here
 * from `units/internal-ui/policy/policyRules.ts`, which re-exports them and keeps its own `noIndex`
 * and `pageAnswerRules`. Pure: the per-merge Playwright specs and the hourly header check of a
 * deployed environment run the same rules. Each answers pass, or fail with a reason that names no
 * secret (a nonce is never printed).
 */

/** A rule's answer. */
export type RuleResult =
  { readonly pass: true } | { readonly pass: false; readonly reason: string };

const pass: RuleResult = { pass: true };
const failed = (reason: string): RuleResult => ({ pass: false, reason });

/** The headers of one answer, as a list of values per lower-case name (a header may repeat). */
export type HeaderValues = Readonly<Record<string, readonly string[]>>;

/** The options every policy rule takes. */
export type PolicyRuleOptions = {
  /** A deployed host that keeps the baseline header: the page policy plus the baseline only. */
  readonly allowBaseline?: boolean;
  /** The development policy (with `'unsafe-eval'`) is expected. */
  readonly development?: boolean;
};

const valuesOf = (headers: HeaderValues, name: string): readonly string[] =>
  headers[name.toLowerCase()] ?? [];

/** A fixed, well-formed nonce, used only to build the expected policy shape. */
const SHAPE_NONCE = "AAAAAAAAAAAAAAAAAAAAAA==";

/**
 * Exactly one policy header equal to the page policy apart from its nonce; with `allowBaseline`
 * (a deployed host that keeps the baseline header), that policy plus the baseline only.
 */
export function onePolicyHeader(
  headers: HeaderValues,
  options: PolicyRuleOptions = {},
): RuleResult {
  const policies = valuesOf(headers, "content-security-policy").flatMap((v) =>
    // Two policies merged into one header are separated by a comma.
    v.split(",").map((p) => p.trim()),
  );
  const expected = policyShape(buildPagePolicy(SHAPE_NONCE, { development: options.development }));
  const page = policies.filter((p) => policyShape(p) === expected);
  const others = policies.filter((p) => policyShape(p) !== expected);
  // The reason text predates the move and is matched by internal-ui's header-check tests.
  if (page.length !== 1) return failed(`expected one internal policy, found ${page.length}`);
  if (others.length === 0) return pass;
  if (options.allowBaseline && others.length === 1 && others[0] === BASELINE_POLICY) return pass;
  return failed(`unexpected policy header: ${policyShape(others[0]!)}`);
}

/** The nonce of the answer's page policy, if it is well formed. */
export function answerNonce(headers: HeaderValues): string | undefined {
  for (const value of valuesOf(headers, "content-security-policy")) {
    const nonce = nonceOf(value);
    if (nonce !== undefined) return nonce;
  }
  return undefined;
}

/** The nonce decodes to 16 bytes. */
export function nonceIsSixteenBytes(nonce: string | undefined): RuleResult {
  return nonce !== undefined && isWellFormedNonce(nonce)
    ? pass
    : failed("the nonce is missing or is not 16 bytes");
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Every `<script>` element in the HTML carries the nonce (and there is at least one). */
export function nonceOnEveryScript(html: string, nonce: string | undefined): RuleResult {
  if (nonce === undefined) return failed("no nonce in the policy");
  const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
  if (scripts.length === 0) return failed("the page has no script element");
  const missing = scripts.filter((tag) => !new RegExp(`\\bnonce="${escape(nonce)}"`).test(tag));
  return missing.length === 0
    ? pass
    : failed(`${missing.length} of ${scripts.length} scripts carry no nonce or another one`);
}

/** Two loads of the same page answered different nonces. */
export function nonceDiffers(first: string | undefined, second: string | undefined): RuleResult {
  if (first === undefined || second === undefined) return failed("a load had no nonce");
  return first !== second ? pass : failed("the nonce did not change between loads");
}

/** No prebuilt-page cache header (`x-nextjs-cache`), which a static page answers. */
export function noCacheHit(headers: HeaderValues): RuleResult {
  return valuesOf(headers, "x-nextjs-cache").length === 0
    ? pass
    : failed("the answer carries x-nextjs-cache");
}

/** `Cache-Control` includes `no-store`. */
export function noStore(headers: HeaderValues): RuleResult {
  const values = valuesOf(headers, "cache-control");
  return values.some((v) => /(^|[\s,])no-store([\s,]|$)/i.test(v))
    ? pass
    : failed("Cache-Control has no no-store");
}

/** No `X-Robots-Tag` at all: a family page is not hidden from search (security design section 4). */
export function noRobotsTag(headers: HeaderValues): RuleResult {
  return valuesOf(headers, "x-robots-tag").length === 0
    ? pass
    : failed("a family page answers X-Robots-Tag");
}

/** Turns a Fetch `Headers` (or Playwright's header array) into {@link HeaderValues}. */
export function headerValues(
  entries: Iterable<readonly [string, string]> | readonly { name: string; value: string }[],
): HeaderValues {
  const out: Record<string, string[]> = {};
  for (const entry of entries as Iterable<unknown>) {
    const [name, value] = Array.isArray(entry)
      ? (entry as [string, string])
      : [(entry as { name: string }).name, (entry as { value: string }).value];
    (out[name.toLowerCase()] ??= []).push(value);
  }
  return out;
}

/**
 * Every per-answer rule of one family page (security design section 5). The nonce on scripts needs
 * the HTML too; the change of nonce between two loads is `nonceDiffers`, applied by the caller.
 */
export function familyPageAnswerRules(
  headers: HeaderValues,
  html: string,
  options: PolicyRuleOptions = {},
): RuleResult[] {
  const nonce = answerNonce(headers);
  return [
    onePolicyHeader(headers, options),
    nonceIsSixteenBytes(nonce),
    nonceOnEveryScript(html, nonce),
    noCacheHit(headers),
    noStore(headers),
    noRobotsTag(headers),
  ];
}
