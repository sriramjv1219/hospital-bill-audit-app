import { buildPagePolicy } from "@/contracts/shared/security/pagePolicy";

/*
 * The Content Security Policy of the internal pages (internal-ui NFR7.3; security-design section 2;
 * code-generation Step 13). Since family-ui CN-FU9 (code generation Step 3) the definition lives in
 * `contracts/shared/security/pagePolicy.ts`, shared with the family pages; this module re-exports it
 * under its old names, so the internal callers and their tests keep working unchanged.
 */
export {
  BASELINE_POLICY,
  base64Of,
  isWellFormedNonce,
  NONCE_BYTES,
  NONCE_HEADER,
  nonceOf,
  policyShape,
} from "@/contracts/shared/security/pagePolicy";

/** The internal policy is the shared page policy. */
export const buildInternalPolicy = buildPagePolicy;

/** The robots header every internal page answers (Infrastructure Design R-07; no `robots.txt` rule). */
export const ROBOTS_HEADER_VALUE = "noindex, nofollow";
