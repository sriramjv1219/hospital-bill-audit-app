// Step 51: the deploy gate (Step 49; cicd-pipeline sections 3, 4 and 6; Infrastructure Design
// R-01, R-05) with stub checks and stub migration sequences; the database form is
// tests/db/session-privacy/postDeploy.test.ts. And the nightly job's failure step (R-06), run as
// the real script with a fake `gh` on its PATH: no test calls GitHub. Made-up credentials only.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FI_SESSION_MIGRATION_URL_ENV } from "@/units/feedback-insights/session/sessionStoreConfig";
import {
  deployGate,
  gateProfile,
  only,
  ownerMigrationEnv,
  sessionSteps,
  sharedMigrationSteps,
  type CheckRunner,
  type MigrationStep,
} from "@/scripts/session-privacy/deploy-gate";

const ENV = {
  SESSION_PRIVACY_CHECK_DATABASE_URL: "postgres://check:made-up-1@db.invalid/s",
  SESSION_PRIVACY_MIGRATION_DATABASE_URL: "postgres://migrate:made-up-2@db.invalid/s",
  OTHER_MIGRATION_DATABASE_URL: "postgres://other:made-up-3@db.invalid/s",
  UNRELATED: "x",
};

/** A recording world: which checks and steps ran, in order, and with what. */
function world(options: { pre?: number; post?: number; failAt?: string } = {}) {
  const ran: string[] = [];
  const seen: Record<string, Record<string, string | undefined>> = {};
  const check: CheckRunner = async (_profile, phase, env) => {
    ran.push(phase);
    seen[phase] = { ...env };
    const code = phase === "pre-migration" ? (options.pre ?? 0) : (options.post ?? 0);
    return { text: `${phase} ${code === 0 ? "passed" : "FAILED"}`, exitCode: code };
  };
  const step = (label: string, env: string): MigrationStep => ({
    label,
    env,
    run: async (stepEnv) => {
      ran.push(label);
      seen[label] = { ...stepEnv };
      if (options.failAt === label) {
        throw new Error(`could not connect to ${stepEnv[env] ?? "nothing"}`);
      }
      return `${label} migrate: applied 1`;
    },
  });
  const migrations = [
    step("session-privacy", "SESSION_PRIVACY_MIGRATION_DATABASE_URL"),
    step("other", "OTHER_MIGRATION_DATABASE_URL"),
  ];
  return { ran, seen, check, migrations };
}

describe("the deploy gate (R-05)", () => {
  it("runs the pre-migration check, every migration in order, then the post-migration check", async () => {
    const w = world();
    const report = await deployGate({ profile: "launch", env: ENV, ...w });
    expect(report.passed).toBe(true);
    expect(w.ran).toEqual(["pre-migration", "session-privacy", "other", "post-migration"]);
  });

  it("never runs a migration after a failed pre-migration check", async () => {
    const w = world({ pre: 1 });
    const report = await deployGate({ profile: "launch", env: ENV, ...w });
    expect(report).toMatchObject({ passed: false, stoppedAt: "pre-migration" });
    expect(w.ran).toEqual(["pre-migration"]);
  });

  it("stops at a failed migration, runs nothing after it, and prints no credential", async () => {
    const w = world({ failAt: "session-privacy" });
    const report = await deployGate({ profile: "ci", env: ENV, ...w });
    expect(report).toMatchObject({ passed: false, stoppedAt: "session-privacy" });
    expect(w.ran).toEqual(["pre-migration", "session-privacy"]);
    const text = report.lines.join("\n");
    expect(text).toContain("session-privacy migrate: FAILED");
    expect(text).not.toContain("made-up-2");
  });

  it("fails on the post-migration check after the migrations ran", async () => {
    const w = world({ post: 1 });
    const report = await deployGate({ profile: "launch", env: ENV, ...w });
    expect(report).toMatchObject({ passed: false, stoppedAt: "post-migration" });
    expect(w.ran).toEqual(["pre-migration", "session-privacy", "other", "post-migration"]);
  });

  it("hands each step only its own credential", async () => {
    const w = world();
    await deployGate({ profile: "launch", env: ENV, ...w });
    expect(w.seen["pre-migration"]).toEqual({
      SESSION_PRIVACY_CHECK_DATABASE_URL: ENV.SESSION_PRIVACY_CHECK_DATABASE_URL,
    });
    expect(w.seen["session-privacy"]).toEqual({
      SESSION_PRIVACY_MIGRATION_DATABASE_URL: ENV.SESSION_PRIVACY_MIGRATION_DATABASE_URL,
    });
    expect(w.seen.other).toEqual({
      OTHER_MIGRATION_DATABASE_URL: ENV.OTHER_MIGRATION_DATABASE_URL,
    });
    expect(only({ A: "1", B: "", C: undefined }, ["A", "B", "C"])).toEqual({ A: "1" });
  });

  it("orders the shared migration step document-intake, case-processing, session-privacy, then each owner", () => {
    expect(sharedMigrationSteps().map((s) => s.label)).toEqual([
      "document-intake",
      "case-processing",
      "session-privacy",
      "session-feedback-insights",
    ]);
    expect(sessionSteps().map((s) => s.env)).toEqual([
      "SESSION_PRIVACY_MIGRATION_DATABASE_URL",
      FI_SESSION_MIGRATION_URL_ENV,
    ]);
    expect(ownerMigrationEnv("session_feedback_insights")).toBe(FI_SESSION_MIGRATION_URL_ENV);
  });

  it("refuses an owner sequence without its credential, and reads its profile argument", async () => {
    const owner = sessionSteps()[1]!;
    await expect(owner.run({})).rejects.toThrow(FI_SESSION_MIGRATION_URL_ENV);
    expect(gateProfile([])).toBe("launch");
    expect(gateProfile(["--profile", "ci"])).toBe("ci");
    expect(gateProfile(["--profile", "staging"])).toBeUndefined();
  });
});

describe("the nightly job's failure step (R-06)", () => {
  const SCRIPT = path.join(process.cwd(), "scripts/session-privacy/nightly-issue.mjs");
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "sp-gh-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A fake `gh` that records its arguments and answers `issue list` with `listed`. */
  function fakeGh(listed: unknown[]) {
    const log = path.join(dir, "calls.jsonl");
    const answer = path.join(dir, "list.json");
    writeFileSync(answer, JSON.stringify(listed));
    const gh = path.join(dir, "gh");
    writeFileSync(
      gh,
      [
        `#!${process.execPath}`,
        "const fs = require('node:fs');",
        `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
        `if (process.argv[2] === 'issue' && process.argv[3] === 'list') process.stdout.write(fs.readFileSync(${JSON.stringify(answer)}, 'utf8'));`,
      ].join("\n"),
    );
    chmodSync(gh, 0o755);
    return () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
  }

  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: `${dir}:${process.env.PATH}`,
        GH_TOKEN: "made-up-token",
        ...env,
      },
    });
  const RUN = { GITHUB_SHA: "0123abcd", RUN_URL: "https://example.invalid/runs/1" };

  it("opens one issue with its own title when none is open", () => {
    const calls = fakeGh([{ number: 7, title: "case-processing nightly real-timing run failed" }]);
    const answer = run(RUN);
    expect(answer.status).toBe(0);
    const made = calls().at(-1)!;
    expect(made.slice(0, 4)).toEqual([
      "issue",
      "create",
      "--title",
      "session-privacy nightly real-timing run failed",
    ]);
    expect(made[5]).toContain("release is blocked for session-privacy paths");
    expect(made[5]).toContain("0123abcd");
    expect(answer.stdout).not.toContain("made-up-token");
  });

  it("comments on the open issue with exactly that title", () => {
    const calls = fakeGh([{ number: 12, title: "session-privacy nightly real-timing run failed" }]);
    expect(run(RUN).status).toBe(0);
    expect(calls().at(-1)!.slice(0, 3)).toEqual(["issue", "comment", "12"]);
  });

  it("refuses to run without the commit and the run's address", () => {
    fakeGh([]);
    expect(run({}).status).toBe(2);
  });
});
