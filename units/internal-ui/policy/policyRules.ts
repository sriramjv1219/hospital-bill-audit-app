import {
  answerNonce,
  noCacheHit,
  nonceIsSixteenBytes,
  nonceOnEveryScript,
  noStore,
  onePolicyHeader,
  type HeaderValues,
  type PolicyRuleOptions,
  type RuleResult,
} from "@/contracts/shared/security/pageAnswerRules";
import { ROBOTS_HEADER_VALUE } from "@/units/internal-ui/policy/buildInternalPolicy";

/*
 * The checks of an internal page's answer (internal-ui NFR7.3, NFR8.1; security-design section 2;
 * Infrastructure Design R-01, R-08; code-generation Step 13). Since family-ui CN-FU9 (code generation
 * Step 3) the rules both page sets share live in `contracts/shared/security/pageAnswerRules.ts`; this
 * module re-exports them and keeps the two that are the internal pages' own: `noIndex` and
 * `pageAnswerRules`.
 */
export {
  answerNonce,
  headerValues,
  noCacheHit,
  nonceDiffers,
  nonceIsSixteenBytes,
  nonceOnEveryScript,
  noStore,
  onePolicyHeader,
  type HeaderValues,
  type RuleResult,
} from "@/contracts/shared/security/pageAnswerRules";

const pass: RuleResult = { pass: true };

/** `X-Robots-Tag: noindex, nofollow`. */
export function noIndex(headers: HeaderValues): RuleResult {
  return (headers["x-robots-tag"] ?? []).some((v) => v.trim() === ROBOTS_HEADER_VALUE)
    ? pass
    : { pass: false, reason: "X-Robots-Tag is not noindex, nofollow" };
}

/** Every per-answer rule of one internal page (the nonce on scripts needs the HTML too). */
export function pageAnswerRules(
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
    noIndex(headers),
  ];
}
