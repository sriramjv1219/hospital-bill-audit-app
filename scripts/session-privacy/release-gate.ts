// session-privacy's release-gate additions (code-generation Step 50; cicd-pipeline section 3, stage
// 9; Infrastructure Design R-06). The production release workflow, written in the CI Pipeline stage,
// runs this step beside the existing release-gate checks; the tag is made only when every check
// passes:
//   1. the marker test (security-design section 8) passed on the release commit;
//   2. the last successful run of the nightly job `session-privacy-endings-nightly`, read through
//      `gh api` (the job's `conclusion` and the run's `head_sha`), is on a commit no older than the
//      last change to session-privacy paths (R-06);
//   3. the timing tests (stage 7) passed, when this unit's code, the sweep settings or the server size
//      changed since the last release;
//   4. the production settings: `APP_BUILD_PROFILE=launch`, time scale 1, `NEXT_TELEMETRY_DISABLED=1`,
//      the `SESSION_PRIVACY_AFTER_RESPONSE` value of the hosting decision, the beta switch off;
//   5. the hand checklist (console-only settings) is recorded for this release;
//   6. the restore drill has a passing record from the last 12 months.
// The evidence is a small JSON file the release workflow assembles; `gh` and GITHUB_TOKEN are the
// runner's own, as in the nightly issue step.
//   npx tsx --conditions=react-server --import ./scripts/lib/server-only-hook.mjs \
//     scripts/session-privacy/release-gate.ts release-evidence.json
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  AFTER_RESPONSE_MODES,
  readAfterResponseMode,
  type AfterResponseMode,
} from "@/contracts/server/config/afterResponseMode";
import { BETA_ENABLED_ENV, TIME_SCALE_ENV } from "@/units/session-privacy/config";

/** The nightly workflow file and the job's display name (`name:` in the workflow). */
export const NIGHTLY_WORKFLOW = "case-processing-nightly.yml";
export const NIGHTLY_JOB_NAME = "session-privacy endings at real timings";

/** The paths whose change makes a new nightly run needed (the database step's filter, R-07). */
export const SESSION_PRIVACY_PATHS: readonly string[] = [
  "contracts/",
  "units/session-privacy/",
  "units/feedback-insights/",
  "units/case-processing/",
  "units/document-intake/",
  "migrations/session-privacy/",
  "migrations/session-feedback-insights/",
  "infra/session-privacy/",
  "scripts/session-privacy/",
  "scripts/rules-access/test-db.mjs",
  "tests/db/session-privacy/",
  "tests/unit/session-privacy/",
  "jest.db.config.ts",
  "package-lock.json",
  ".github/workflows/checks.yml",
];

/** A run the release workflow found: the commit it ran on and whether it passed. */
export interface RunEvidence {
  readonly commit: string;
  readonly passed: boolean;
}

/** What the release workflow hands the gate. */
export interface ReleaseEvidence {
  readonly releaseCommit: string;
  readonly markerTest?: RunEvidence;
  /** The newest commit that changed a session-privacy path. */
  readonly lastSessionPrivacyChange: string;
  readonly timing: { readonly needed: boolean; readonly run?: RunEvidence };
  /** The hand checklist ticked for a release, named by its commit. */
  readonly handChecklist?: { readonly releaseCommit: string; readonly ticked: boolean };
  /** The last restore drill: when, and whether it passed. */
  readonly restoreDrill?: { readonly at: string; readonly passed: boolean };
  /** The `after()` value the hosting decision recorded (R-02). */
  readonly hostingDecision?: AfterResponseMode;
}

/** The gate's answer and every reason it failed. */
export interface ReleaseGateAnswer {
  readonly pass: boolean;
  readonly reasons: readonly string[];
}

/** Runs `gh api <path>` and answers the parsed JSON. */
export type GhApi = (apiPath: string) => unknown;

/** What the gate reads besides the evidence. */
export interface ReleaseGateDeps {
  /** The production environment's names (secret values are never read). */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly ghApi: GhApi;
  /** True when `ancestor` is `commit` or one of its ancestors. */
  readonly isAncestorOrSame: (ancestor: string, commit: string) => boolean;
  readonly now: () => number;
}

const COMMIT = /^[0-9a-f]{7,64}$/;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

interface WorkflowRuns {
  readonly workflow_runs?: readonly { readonly id: number; readonly head_sha: string }[];
}
interface RunJobs {
  readonly jobs?: readonly { readonly name: string; readonly conclusion: string | null }[];
}

/**
 * The last successful `session-privacy-endings-nightly` run on `main`, newest first, from `gh api`:
 * the run's `head_sha` and the job's `conclusion`. Undefined when none of the recent runs passed it.
 */
export function readNightlyRun(ghApi: GhApi): RunEvidence | undefined {
  const runs = ghApi(
    `repos/{owner}/{repo}/actions/workflows/${NIGHTLY_WORKFLOW}/runs?branch=main&per_page=30`,
  ) as WorkflowRuns;
  for (const run of runs.workflow_runs ?? []) {
    const jobs = ghApi(`repos/{owner}/{repo}/actions/runs/${run.id}/jobs`) as RunJobs;
    const job = (jobs.jobs ?? []).find((j) => j.name === NIGHTLY_JOB_NAME);
    if (job?.conclusion === "success") return { commit: run.head_sha, passed: true };
  }
  return undefined;
}

/** The production settings (check 4). */
function settingsReasons(
  env: ReleaseGateDeps["env"],
  hostingDecision: AfterResponseMode | undefined,
): string[] {
  const reasons: string[] = [];
  if (env.APP_BUILD_PROFILE !== "launch") reasons.push("APP_BUILD_PROFILE is not launch");
  const scale = env[TIME_SCALE_ENV];
  if (scale !== undefined && scale !== "" && Number(scale) !== 1)
    reasons.push(`${TIME_SCALE_ENV} is not 1`);
  if (env.NEXT_TELEMETRY_DISABLED !== "1") reasons.push("NEXT_TELEMETRY_DISABLED is not 1");
  if ((env[BETA_ENABLED_ENV] ?? "") === "true") reasons.push(`${BETA_ENABLED_ENV} is on`);
  if (!hostingDecision || !AFTER_RESPONSE_MODES.includes(hostingDecision)) {
    reasons.push("the hosting decision's SESSION_PRIVACY_AFTER_RESPONSE value is not recorded");
  } else {
    const mode = readAfterResponseMode(env);
    if (!mode.ok) reasons.push("SESSION_PRIVACY_AFTER_RESPONSE is not available or unavailable");
    else if (mode.value !== hostingDecision)
      reasons.push(
        `SESSION_PRIVACY_AFTER_RESPONSE is ${mode.value}, the hosting decision says ${hostingDecision}`,
      );
  }
  return reasons;
}

/** The gate. */
export function releaseGate(evidence: ReleaseEvidence, deps: ReleaseGateDeps): ReleaseGateAnswer {
  if (![evidence.releaseCommit, evidence.lastSessionPrivacyChange].every((c) => COMMIT.test(c))) {
    return {
      pass: false,
      reasons: ["the release evidence names a commit that is not a commit hash"],
    };
  }
  const reasons: string[] = [];
  const marker = evidence.markerTest;
  if (!marker || !marker.passed || marker.commit !== evidence.releaseCommit)
    reasons.push("the marker test did not pass on the release commit");

  let nightly: RunEvidence | undefined;
  try {
    nightly = readNightlyRun(deps.ghApi);
  } catch {
    reasons.push("the nightly runs could not be read through gh api");
  }
  if (!reasons.some((r) => r.includes("gh api"))) {
    if (!nightly) {
      reasons.push("no successful session-privacy-endings-nightly run was found");
    } else if (
      !COMMIT.test(nightly.commit) ||
      !deps.isAncestorOrSame(evidence.lastSessionPrivacyChange, nightly.commit)
    ) {
      reasons.push(
        "the last successful session-privacy-endings-nightly run is older than the last change to session-privacy paths",
      );
    }
  }

  if (evidence.timing.needed && !evidence.timing.run?.passed)
    reasons.push("the timing tests are needed and did not pass");
  reasons.push(...settingsReasons(deps.env, evidence.hostingDecision));

  const checklist = evidence.handChecklist;
  if (!checklist || !checklist.ticked || checklist.releaseCommit !== evidence.releaseCommit)
    reasons.push("the hand checklist is not recorded for this release");

  const drill = evidence.restoreDrill;
  const drillAt = drill ? Date.parse(drill.at) : Number.NaN;
  if (!drill || !drill.passed || Number.isNaN(drillAt) || deps.now() - drillAt > YEAR_MS)
    reasons.push("the restore drill has no passing record from the last 12 months");
  return { pass: reasons.length === 0, reasons };
}

/** `git merge-base --is-ancestor`: true when `ancestor` is `commit` or reachable from it. */
export function gitIsAncestorOrSame(ancestor: string, commit: string, cwd?: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, commit], {
      stdio: "ignore",
      ...(cwd ? { cwd } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/** The newest commit at or before `ref` that changed a session-privacy path. */
export function gitLastSessionPrivacyChange(ref = "HEAD", cwd?: string): string {
  return execFileSync("git", ["log", "-1", "--format=%H", ref, "--", ...SESSION_PRIVACY_PATHS], {
    encoding: "utf8",
    ...(cwd ? { cwd } : {}),
  }).trim();
}

/** The runner's `gh api`, with its own GITHUB_TOKEN from the environment. */
export const runnerGhApi: GhApi = (apiPath) =>
  JSON.parse(execFileSync("gh", ["api", apiPath], { encoding: "utf8" })) as unknown;

/** Reads the evidence file; undefined when it cannot be read or parsed. */
export function readEvidence(path: string): ReleaseEvidence | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ReleaseEvidence;
  } catch {
    return undefined;
  }
}

/* istanbul ignore next -- the command-line entry; releaseGate and its readers are tested */
if (require.main === module) {
  const evidence = readEvidence(process.argv[2] ?? "release-evidence.json");
  const answer = evidence
    ? releaseGate(evidence, {
        env: process.env,
        ghApi: runnerGhApi,
        isAncestorOrSame: gitIsAncestorOrSame,
        now: Date.now,
      })
    : { pass: false, reasons: ["no readable release evidence"] };
  if (answer.pass) console.log("session-privacy release gate passed");
  for (const reason of answer.reasons) console.log(`::error::${reason}`);
  process.exitCode = answer.pass ? 0 : 1;
}
