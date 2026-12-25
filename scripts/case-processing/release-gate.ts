// case-processing's release-gate additions (cicd-pipeline section 3, stage 9; code-generation
// Step 49; Infrastructure Design review-02 R-15 via Q3 A). The production release workflow, built
// with hosting, runs this step beside the existing release-gate checks; the tag is created only
// when every check passes:
//   1. the marker test passed on the release commit (stage 7);
//   2. the last nightly real-timing run (`case-processing-worker-nightly`) passed on a commit no older
//      than the last change to case-processing paths;
//   3. the timing tests (stage 6) passed, when this unit's code, the worker settings or the reader
//      changed since the last release;
//   4. the production settings are in range, with `APP_BUILD_PROFILE=launch`, time scale 1 and the
//      in-app worker off;
//   5. `ADAPTER_ALLOW_LIST.launch` names at least one approved reader: while it is empty no production
//      tag is made (Q3 A), so no real bill is ever read without one.
// The evidence is a small JSON file the release workflow assembles from the runs it found.
//   npx tsx scripts/case-processing/release-gate.ts release-evidence.json
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ADAPTER_ALLOW_LIST, type BuildProfile } from "@/contracts/server/config/runtimeConfig";
import {
  JOB_DATABASE_URL_ENV,
  MIGRATION_DATABASE_URL_ENV,
  OPERATIONS_DATABASE_URL_ENV,
  PROCESS_ENV,
  readCaseProcessingConfig,
  SETTING_ENV,
} from "@/units/case-processing/config";
import { inAppWorkerAllowed } from "@/units/case-processing/worker/inAppWorker";

/** A run the release workflow found: the commit it ran on and whether it passed. */
export interface RunEvidence {
  readonly commit: string;
  readonly passed: boolean;
}

/** What the release workflow hands the gate. */
export interface ReleaseEvidence {
  readonly releaseCommit: string;
  readonly markerTest?: RunEvidence;
  readonly nightly?: RunEvidence;
  /** The newest commit that changed a case-processing path. */
  readonly lastProcessingChange: string;
  /** Whether the timing tests are needed, and their run when they are. */
  readonly timing: { readonly needed: boolean; readonly run?: RunEvidence };
}

/** The gate's answer and every reason it failed. */
export interface ReleaseGateAnswer {
  readonly pass: boolean;
  readonly reasons: readonly string[];
}

/** What the gate reads besides the evidence. */
export interface ReleaseGateDeps {
  /** The production environment's case-processing names (secret values are never read). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** True when `ancestor` is `commit` or one of its ancestors. */
  readonly isAncestorOrSame: (ancestor: string, commit: string) => boolean;
  readonly allowList?: Readonly<Record<BuildProfile, readonly string[]>>;
}

const COMMIT = /^[0-9a-f]{7,64}$/;

/** The environment with its credentials removed, so the settings can be checked by name only. */
function withoutCredentials(env: ReleaseGateDeps["env"]): Record<string, string | undefined> {
  const out = { ...env };
  for (const name of [
    OPERATIONS_DATABASE_URL_ENV,
    JOB_DATABASE_URL_ENV,
    MIGRATION_DATABASE_URL_ENV,
  ])
    delete out[name];
  return out;
}

/** The production settings (check 4). */
function settingsReasons(env: ReleaseGateDeps["env"]): string[] {
  const reasons: string[] = [];
  if (env.APP_BUILD_PROFILE !== "launch") reasons.push("APP_BUILD_PROFILE is not launch");
  const scale = env[SETTING_ENV.timeScale];
  if (scale !== undefined && scale !== "" && Number(scale) !== 1)
    reasons.push(`${SETTING_ENV.timeScale} is not 1`);
  if (inAppWorkerAllowed("launch")) reasons.push("the in-app worker is allowed in launch");
  for (const kind of ["app", "worker"] as const) {
    const read = readCaseProcessingConfig(
      { ...withoutCredentials(env), [PROCESS_ENV]: kind },
      "launch",
    );
    if (!read.ok) reasons.push(`the ${kind} settings are refused: ${read.error.reason}`);
  }
  return reasons;
}

/** The gate. */
export function releaseGate(evidence: ReleaseEvidence, deps: ReleaseGateDeps): ReleaseGateAnswer {
  const reasons: string[] = [];
  const commits = [evidence.releaseCommit, evidence.lastProcessingChange];
  if (!commits.every((c) => COMMIT.test(c))) {
    return {
      pass: false,
      reasons: ["the release evidence names a commit that is not a commit hash"],
    };
  }
  const marker = evidence.markerTest;
  if (!marker || !marker.passed || marker.commit !== evidence.releaseCommit)
    reasons.push("the marker test did not pass on the release commit");
  const nightly = evidence.nightly;
  if (!nightly || !nightly.passed) {
    reasons.push("the last nightly real-timing run did not pass");
  } else if (
    !COMMIT.test(nightly.commit) ||
    !deps.isAncestorOrSame(evidence.lastProcessingChange, nightly.commit)
  ) {
    reasons.push(
      "the last nightly real-timing run is older than the last change to case-processing paths",
    );
  }
  if (evidence.timing.needed && !evidence.timing.run?.passed)
    reasons.push("the timing tests are needed and did not pass");
  reasons.push(...settingsReasons(deps.env));
  if ((deps.allowList ?? ADAPTER_ALLOW_LIST).launch.length === 0)
    reasons.push("no reader is approved in `launch` (ADAPTER_ALLOW_LIST.launch is empty)");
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
    ? releaseGate(evidence, { env: process.env, isAncestorOrSame: gitIsAncestorOrSame })
    : { pass: false, reasons: ["no readable release evidence"] };
  if (answer.pass) console.log("case-processing release gate passed");
  for (const reason of answer.reasons) console.log(`::error::${reason}`);
  process.exitCode = answer.pass ? 0 : 1;
}
