import {
  BASELINE_POLICY,
  buildInternalPolicy,
  isWellFormedNonce,
  nonceOf,
  policyShape,
  ROBOTS_HEADER_VALUE,
} from "@/units/internal-ui/policy/buildInternalPolicy";

/*
 * The checks of an internal page's answer (internal-ui NFR7.3, NFR8.1; security-design section 2;
 * Infrastructure Design R-01, R-08; code-generation Step 13). Pure: the per-merge Playwright spec and
 * the hourly header check of a deployed environment run the same rules. Each answers pass, or fail
 * with a reason that names no secret (a nonce is never printed).
 */

/** A rule's answer. */
export type RuleResult =
  { readonly pass: true } | { readonly pass: false; readonly reason: string };

const pass: RuleResult = { pass: true };
const failed = (reason: string): RuleResult => ({ pass: false, reason });

/** The headers of one answer, as a list of values per lower-case name (a header may repeat). */
export type HeaderValues = Readonly<Record<string, readonly string[]>>;

const valuesOf = (headers: HeaderValues, name: string): readonly string[] =>
  headers[name.toLowerCase()] ?? [];

/**
 * Exactly one policy header equal to the internal policy apart from its nonce; with `allowBaseline`
 * (a deployed host that keeps the baseline header), that policy plus the baseline only.
 */
export function onePolicyHeader(
  headers: HeaderValues,
  options: { readonly allowBaseline?: boolean; readonly development?: boolean } = {},
): RuleResult {
  const policies = valuesOf(headers, "content-security-policy").flatMap((v) =>
    // Two policies merged into one header are separated by a comma.
    v.split(",").map((p) => p.trim()),
  );
  const expected = policyShape(
    buildInternalPolicy("AAAAAAAAAAAAAAAAAAAAAA==", { development: options.development }),
  );
  const internal = policies.filter((p) => policyShape(p) === expected);
  const others = policies.filter((p) => policyShape(p) !== expected);
  if (internal.length !== 1)
    return failed(`expected one internal policy, found ${internal.length}`);
  if (others.length === 0) return pass;
  if (options.allowBaseline && others.length === 1 && others[0] === BASELINE_POLICY) return pass;
  return failed(`unexpected policy header: ${policyShape(others[0]!)}`);
}

/** The nonce of the answer's internal policy, if it is well formed. */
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

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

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

/** `X-Robots-Tag: noindex, nofollow`. */
export function noIndex(headers: HeaderValues): RuleResult {
  return valuesOf(headers, "x-robots-tag").some((v) => v.trim() === ROBOTS_HEADER_VALUE)
    ? pass
    : failed("X-Robots-Tag is not noindex, nofollow");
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

/** Every per-answer rule of one internal page (the nonce on scripts needs the HTML too). */
export function pageAnswerRules(
  headers: HeaderValues,
  html: string,
  options: { readonly allowBaseline?: boolean; readonly development?: boolean } = {},
): RuleResult[] {
  const nonce = answerNonce(headers);
  return [
    onePolicyHeader(headers, options),
    nonceIsSixteenBytes(nonce),
    nonceOnEveryScript(html, nonce),
    noCacheHit(headers),
    noStore(headers),
    noIndex(headers),
  ];
}
