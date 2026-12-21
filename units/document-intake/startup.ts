// document-intake's start-up checks and the probe token match (code-generation Steps 56 and 58;
// BR8.6, NFR8.7, NFR9.1; infrastructure-design review R-06).
//   - The launch profile refuses the beta on, and any beta sink or consent lookup wired.
//   - The launch profile refuses a start with no residency decision in force, or with the test
//     set-up decision, as test-set-quality does (NFR7.12 there). The decision is read by its owner
//     (test-set-quality's register) and passed in: this unit never reads another unit's store.
//   - The beta needs a residency decision in force in every profile.
// A refusal names the rule only, never a value.
import "@/units/document-intake/boundary";
import { timingSafeEqual } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { PROBE_TOKEN_PATTERN } from "@/contracts/server/routes/probe";
import { checkLaunchBeta, type BetaWiring } from "@/units/document-intake/deletion/beta";

/** Where the residency decision in force came from, as its owner records it. */
export type IntakeDecisionOrigin = "staff" | "test-setup";

/** What start-up checks. */
export interface IntakeStartupInput {
  readonly profile: BuildProfile;
  /** The origin of the residency decision in force, or `undefined` when none is. */
  readonly decisionOrigin: IntakeDecisionOrigin | undefined;
  readonly beta: BetaWiring;
}

/** The start-up checks (Steps 56 and 58). */
export function intakeStartupChecks(input: IntakeStartupInput): Result<void> {
  const launch = checkLaunchBeta(input.profile, input.beta);
  if (!launch.ok) return launch;
  if (input.profile === "launch") {
    if (input.decisionOrigin === undefined) {
      return fail("VALIDATION_FAILED", "the launch profile needs a residency decision in force");
    }
    if (input.decisionOrigin === "test-setup") {
      return fail("VALIDATION_FAILED", "a test-setup residency decision is refused in launch");
    }
  }
  if (input.beta.enabled && input.decisionOrigin === undefined) {
    return fail("VALIDATION_FAILED", "the beta hand-over needs a residency decision in force");
  }
  return ok(undefined);
}

/**
 * Whether a presented probe token matches the configured one (R-06). No token configured, a
 * missing or malformed token, or a different one all answer false; the comparison takes the same
 * time whatever the bytes. Neither value is ever logged.
 */
export function probeTokenMatches(configured: string | undefined, presented: unknown): boolean {
  if (configured === undefined || !PROBE_TOKEN_PATTERN.test(configured)) return false;
  if (typeof presented !== "string" || !PROBE_TOKEN_PATTERN.test(presented)) return false;
  const a = Buffer.from(configured, "utf8");
  const b = Buffer.from(presented, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
