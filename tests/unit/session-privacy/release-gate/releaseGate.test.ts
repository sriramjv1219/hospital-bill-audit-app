// Step 51: the release gate (Step 50; cicd-pipeline section 3; Infrastructure Design R-06). The
// nightly job's runs are read through recorded fixture answers of `gh api`; no test calls GitHub.
import { execFileSync } from "node:child_process";
import {
  gitIsAncestorOrSame,
  gitLastSessionPrivacyChange,
  NIGHTLY_JOB_NAME,
  readEvidence,
  readNightlyRun,
  releaseGate,
  SESSION_PRIVACY_PATHS,
  type GhApi,
  type ReleaseEvidence,
} from "@/scripts/session-privacy/release-gate";

const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const RELEASE = "a".repeat(40);
const CHANGE = "b".repeat(40);
const NIGHTLY = "c".repeat(40);
const OLDER = "d".repeat(40);

/** Recorded `gh api` answers: the workflow's runs, newest first, and each run's jobs. */
function fixtureGh(runs: { id: number; sha: string; conclusion: string | null; job?: string }[]): {
  gh: GhApi;
  asked: string[];
} {
  const asked: string[] = [];
  const gh: GhApi = (apiPath) => {
    asked.push(apiPath);
    if (apiPath.includes("/workflows/case-processing-nightly.yml/runs")) {
      return { workflow_runs: runs.map((r) => ({ id: r.id, head_sha: r.sha })) };
    }
    const run = runs.find((r) => apiPath.endsWith(`/runs/${r.id}/jobs`));
    if (!run) throw new Error("unexpected path");
    return {
      jobs: [
        { name: "case-processing database tests at real timings", conclusion: "success" },
        { name: run.job ?? NIGHTLY_JOB_NAME, conclusion: run.conclusion },
      ],
    };
  };
  return { gh, asked };
}

const evidence = (over: Partial<ReleaseEvidence> = {}): ReleaseEvidence => ({
  releaseCommit: RELEASE,
  markerTest: { commit: RELEASE, passed: true },
  lastSessionPrivacyChange: CHANGE,
  timing: { needed: false },
  handChecklist: { releaseCommit: RELEASE, ticked: true },
  restoreDrill: { at: "2026-06-01T00:00:00.000Z", passed: true },
  hostingDecision: "available",
  ...over,
});

const PRODUCTION = {
  APP_BUILD_PROFILE: "launch",
  CASE_PROCESSING_TIME_SCALE: "1",
  NEXT_TELEMETRY_DISABLED: "1",
  SESSION_PRIVACY_AFTER_RESPONSE: "available",
};

/** CHANGE is an ancestor of NIGHTLY (the nightly ran after the change); OLDER is not newer than it. */
const ancestry = (ancestor: string, commit: string) =>
  ancestor === commit || (ancestor === CHANGE && commit === NIGHTLY);

const gate = (ev: ReleaseEvidence, gh: GhApi, env: Record<string, string> = PRODUCTION) =>
  releaseGate(ev, { env, ghApi: gh, isAncestorOrSame: ancestry, now: () => NOW });

describe("the nightly run through gh api (R-06)", () => {
  it("takes the newest run whose session-privacy job succeeded, with the run's head_sha", () => {
    const { gh, asked } = fixtureGh([
      { id: 3, sha: OLDER, conclusion: "failure" },
      { id: 2, sha: NIGHTLY, conclusion: "success" },
      { id: 1, sha: OLDER, conclusion: "success" },
    ]);
    expect(readNightlyRun(gh)).toEqual({ commit: NIGHTLY, passed: true });
    expect(asked).toHaveLength(3);
  });

  it("finds nothing when no recent run passed the job, or the job is missing", () => {
    expect(readNightlyRun(fixtureGh([{ id: 1, sha: NIGHTLY, conclusion: "failure" }]).gh)).toBe(
      undefined,
    );
    expect(
      readNightlyRun(fixtureGh([{ id: 1, sha: NIGHTLY, conclusion: "success", job: "other" }]).gh),
    ).toBe(undefined);
  });
});

describe("the release gate", () => {
  const passing = () => fixtureGh([{ id: 9, sha: NIGHTLY, conclusion: "success" }]).gh;

  it("passes when every check passes", () => {
    expect(gate(evidence(), passing())).toEqual({ pass: true, reasons: [] });
  });

  it("refuses when the nightly job's last success is older than the last session-privacy change", () => {
    const old = fixtureGh([
      { id: 9, sha: NIGHTLY, conclusion: "failure" },
      { id: 8, sha: OLDER, conclusion: "success" },
    ]).gh;
    expect(gate(evidence(), old).reasons).toEqual([
      "the last successful session-privacy-endings-nightly run is older than the last change to session-privacy paths",
    ]);
  });

  it("refuses with no successful nightly run, and when gh api cannot be read", () => {
    expect(gate(evidence(), fixtureGh([]).gh).reasons).toEqual([
      "no successful session-privacy-endings-nightly run was found",
    ]);
    const broken: GhApi = () => {
      throw new Error("gh: HTTP 401");
    };
    expect(gate(evidence(), broken).reasons).toEqual([
      "the nightly runs could not be read through gh api",
    ]);
  });

  it("refuses when the marker test did not pass on the release commit", () => {
    expect(gate(evidence({ markerTest: { commit: OLDER, passed: true } }), passing()).pass).toBe(
      false,
    );
    expect(gate(evidence({ markerTest: undefined }), passing()).reasons).toEqual([
      "the marker test did not pass on the release commit",
    ]);
  });

  it("refuses when the timing tests are needed and did not pass, and not when they are not needed", () => {
    expect(gate(evidence({ timing: { needed: true } }), passing()).reasons).toEqual([
      "the timing tests are needed and did not pass",
    ]);
    expect(
      gate(
        evidence({ timing: { needed: true, run: { commit: RELEASE, passed: true } } }),
        passing(),
      ).pass,
    ).toBe(true);
  });

  it("refuses production settings off the release: profile, time scale, telemetry, beta, after()", () => {
    const answer = gate(evidence(), passing(), {
      APP_BUILD_PROFILE: "skeleton",
      CASE_PROCESSING_TIME_SCALE: "0.1",
      SESSION_PRIVACY_BETA_ENABLED: "true",
      SESSION_PRIVACY_AFTER_RESPONSE: "unavailable",
    });
    expect(answer.reasons).toEqual([
      "APP_BUILD_PROFILE is not launch",
      "CASE_PROCESSING_TIME_SCALE is not 1",
      "NEXT_TELEMETRY_DISABLED is not 1",
      "SESSION_PRIVACY_BETA_ENABLED is on",
      "SESSION_PRIVACY_AFTER_RESPONSE is unavailable, the hosting decision says available",
    ]);
    expect(gate(evidence({ hostingDecision: undefined }), passing()).reasons).toEqual([
      "the hosting decision's SESSION_PRIVACY_AFTER_RESPONSE value is not recorded",
    ]);
  });

  it("refuses without the hand checklist for this release", () => {
    expect(
      gate(evidence({ handChecklist: { releaseCommit: OLDER, ticked: true } }), passing()).reasons,
    ).toEqual(["the hand checklist is not recorded for this release"]);
    expect(
      gate(evidence({ handChecklist: { releaseCommit: RELEASE, ticked: false } }), passing()).pass,
    ).toBe(false);
  });

  it("refuses a restore drill older than 12 months, failed or missing", () => {
    const reason = ["the restore drill has no passing record from the last 12 months"];
    expect(
      gate(evidence({ restoreDrill: { at: "2025-12-01T00:00:00.000Z", passed: true } }), passing())
        .reasons,
    ).toEqual(reason);
    expect(
      gate(evidence({ restoreDrill: { at: "2026-12-01T00:00:00.000Z", passed: false } }), passing())
        .reasons,
    ).toEqual(reason);
    expect(gate(evidence({ restoreDrill: undefined }), passing()).reasons).toEqual(reason);
  });

  it("refuses evidence that names something other than a commit", () => {
    expect(gate(evidence({ releaseCommit: "main" }), passing()).reasons).toEqual([
      "the release evidence names a commit that is not a commit hash",
    ]);
  });
});

describe("the git readers", () => {
  it("finds the last session-privacy change and orders commits with git", () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const last = gitLastSessionPrivacyChange("HEAD");
    expect(last).toMatch(/^[0-9a-f]{40}$/);
    expect(gitIsAncestorOrSame(last, head)).toBe(true);
    expect(gitIsAncestorOrSame(head, "0".repeat(40))).toBe(false);
    expect(SESSION_PRIVACY_PATHS).toContain("units/session-privacy/");
  });

  it("answers undefined for evidence it cannot read", () => {
    expect(readEvidence("/nonexistent/release-evidence.json")).toBeUndefined();
  });
});
