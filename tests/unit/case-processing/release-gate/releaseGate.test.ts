// case-processing code-generation Step 50: the post-deploy checks, the start-first deploy step and
// the release gate (cicd-pipeline sections 3 and 6; R-15 via Q3 A; R-18). Each check passes and fails
// as stated; the probe-blocked state does not fail staging and blocks a production tag; the old
// worker's heartbeat row never passes the new-worker check; a refused plain connection is reported
// as passed. Synthetic events and stubs only; the route-boundary check calls the real routes in
// process. No real environment is touched.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as processingRoute from "@/app/api/processing/route";
import { ADAPTER_ALLOW_LIST, type BuildProfile } from "@/contracts/server/config/runtimeConfig";
import {
  checkGrants,
  checkPlainConnection,
  checkProbe,
  checkQueueGauges,
  checkRoleSettings,
  checkRouteBoundary,
  checkScheduledJobs,
  checkWorkerConfig,
  checkWorkerCount,
  EXPECTED_GRANTS,
  EXPECTED_ROLE_SETTINGS,
  formatReport,
  PROBE_BLOCKED,
  reportPasses,
  runPostDeployChecks,
  scheduledJobsAfterStart,
  type CatalogueView,
  type PostDeployDeps,
} from "@/scripts/case-processing/post-deploy-check";
import {
  gitIsAncestorOrSame,
  readEvidence,
  releaseGate,
  type ReleaseEvidence,
} from "@/scripts/case-processing/release-gate";
import {
  isNewWorkerRow,
  startFirstDeploy,
  type HeartbeatRow,
} from "@/scripts/case-processing/start-first-deploy";
import type { StreamItem } from "@/scripts/lib/check-alerts";
import { apiEnv, call, FOREIGN, type ApiEnv } from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";

const T0 = Date.parse("2026-12-25T10:00:00.000Z");
const MIN = 60_000;
const SEC = 1_000;

/** An allow list with one reader approved in `launch` (synthetic name). */
const APPROVED: Readonly<Record<BuildProfile, readonly string[]>> = {
  ...ADAPTER_ALLOW_LIST,
  launch: ["approved-reader"],
};

/** Queue gauges every minute and one live worker every 30 s from `from` for `minutes`. */
function gauges(from: number, minutes: number, workers = 1): StreamItem[] {
  const items: StreamItem[] = [];
  for (let s = 0; s < minutes * 60; s += 30) {
    if (s % 60 === 0)
      items.push({ at: from + s * SEC + 500, name: "case-processing.queue", fields: { count: 0 } });
    items.push({
      at: from + s * SEC + 700,
      name: "case-processing.workers",
      fields: { count: workers },
    });
  }
  return items;
}

/** The catalogue as specified. */
const goodCatalogue = (): CatalogueView => ({
  roles: Object.fromEntries(
    Object.entries(EXPECTED_ROLE_SETTINGS).map(([role, s]) => [
      role,
      { ...s, settings: [...s.settings] },
    ]),
  ),
  grants: JSON.parse(JSON.stringify(EXPECTED_GRANTS)) as CatalogueView["grants"],
});

const LAUNCH_WORKER = {
  APP_BUILD_PROFILE: "launch",
  NEXT_TELEMETRY_DISABLED: "1",
  CASE_PROCESSING_PROCESS: "worker",
};

describe("the post-deploy checks (cicd-pipeline section 6)", () => {
  describe("the route boundary, through the real routes", () => {
    let env: ApiEnv;
    beforeEach(async () => {
      env = await apiEnv();
    });
    afterEach(async () => {
      await env.cleanup();
    });

    it("passes: POST /processing answers 403 to a foreign Origin and 401 without a session", async () => {
      const cookie = await openSession();
      const result = await checkRouteBoundary(({ origin, withSession }) =>
        call(processingRoute.POST, "POST", "/processing", {
          ...(withSession ? { cookie } : {}),
          ...(origin === "foreign" ? { origin: FOREIGN } : {}),
        }).then((r) => r.status),
      );
      expect(result.status).toBe("passed");
    });

    it("fails when either answer is not as specified", async () => {
      expect((await checkRouteBoundary(async () => 202)).status).toBe("failed");
      const noSession = await checkRouteBoundary(async ({ origin }) =>
        origin === "foreign" ? 403 : 202,
      );
      expect(noSession).toMatchObject({
        status: "failed",
        detail: "no session answered 202, not 401",
      });
    });
  });

  it("checks the worker count within 2 minutes of the deploy start", () => {
    expect(checkWorkerCount(gauges(T0, 3), 1, T0).status).toBe("passed");
    expect(checkWorkerCount(gauges(T0, 3, 0), 1, T0).status).toBe("failed");
    expect(checkWorkerCount(gauges(T0, 3), 2, T0).status).toBe("failed");
    expect(checkWorkerCount(gauges(T0 + 3 * MIN, 3), 1, T0).status).toBe("failed");
  });

  it("checks a queue gauge in every minute through the deploy", () => {
    expect(checkQueueGauges(gauges(T0, 6), T0, T0 + 6 * MIN).status).toBe("passed");
    const gap = gauges(T0, 6).filter(
      (e) => !(e.name === "case-processing.queue" && e.at >= T0 + 2 * MIN && e.at < T0 + 3 * MIN),
    );
    expect(checkQueueGauges(gap, T0, T0 + 6 * MIN)).toMatchObject({
      status: "failed",
      detail: "no queue gauge in 1 of 6 minute(s)",
    });
    expect(checkQueueGauges([], T0, T0 + 30 * SEC).status).toBe("failed");
  });

  it("reports the probe blocked while no reader is approved in launch, without failing staging", async () => {
    const start = jest.fn();
    const blocked = await checkProbe({ profile: "launch", start, eventsAfter: async () => [] });
    expect(blocked).toEqual({ name: "probe first look", status: "blocked", detail: PROBE_BLOCKED });
    expect(start).not.toHaveBeenCalled();
    expect(reportPasses("staging", [blocked])).toBe(true);
    expect(reportPasses("production", [blocked])).toBe(false);
  });

  it("passes the probe when its typed job.first-look arrives, and fails otherwise", async () => {
    const start = async () => ({ ok: true as const, at: T0 });
    const firstLook: StreamItem = {
      at: T0 + MIN,
      name: "job.first-look",
      fields: { billKind: "typed", durationMs: 50_000 },
    };
    const ok = await checkProbe({
      profile: "launch",
      start,
      allowList: APPROVED,
      eventsAfter: async () => [firstLook],
    });
    expect(ok.status).toBe("passed");
    const none = await checkProbe({
      profile: "launch",
      start,
      allowList: APPROVED,
      eventsAfter: async () => [],
    });
    expect(none.status).toBe("failed");
    const early = await checkProbe({
      profile: "launch",
      start,
      allowList: APPROVED,
      eventsAfter: async () => [{ ...firstLook, at: T0 - SEC }],
    });
    expect(early.status).toBe("failed");
    const refused = await checkProbe({
      profile: "launch",
      start: async () => ({ ok: false as const, code: "RATE_LIMITED" }),
      allowList: APPROVED,
      eventsAfter: async () => [],
    });
    expect(refused).toMatchObject({
      status: "failed",
      detail: "the probe could not start (RATE_LIMITED)",
    });
  });

  it("checks every scheduled job's run row and the one-minute jobs on the new worker", async () => {
    const expected = [
      { name: "session-idle-sweep", intervalMs: MIN },
      { name: "rules-access-retention", intervalMs: 24 * 60 * MIN },
    ];
    const rows = [
      { name: "session-idle-sweep", lastStartedAt: T0 + 30 * SEC },
      { name: "rules-access-retention" },
    ];
    expect(checkScheduledJobs(rows, expected, T0).status).toBe("passed");
    expect(checkScheduledJobs(rows.slice(0, 1), expected, T0)).toMatchObject({
      status: "failed",
      detail: "no run row for: rules-access-retention",
    });
    expect(
      checkScheduledJobs(
        [{ name: "session-idle-sweep", lastStartedAt: T0 - SEC }, rows[1]!],
        expected,
        T0,
      ).status,
    ).toBe("failed");
    const slept: number[] = [];
    const waited = await scheduledJobsAfterStart({
      readRows: async () => rows,
      expected,
      newWorkerStartedAt: T0,
      now: () => T0 + 30 * SEC,
      sleep: async (ms) => void slept.push(ms),
    });
    expect(waited.status).toBe("passed");
    expect(slept).toEqual([90 * SEC]);
  });

  it("checks the role settings and the grants exactly", () => {
    expect(checkRoleSettings(goodCatalogue()).status).toBe("passed");
    expect(checkGrants(goodCatalogue()).status).toBe("passed");
    const looser = goodCatalogue();
    (
      looser.roles as Record<string, { connectionLimit: number; settings: string[] }>
    ).cp_job!.connectionLimit = 100;
    expect(checkRoleSettings(looser)).toMatchObject({
      status: "failed",
      detail: "settings differ for: cp_job",
    });
    const wider = goodCatalogue();
    (wider.grants.cp_job!.tables as Record<string, string[]>).processing_job = ["INSERT", "SELECT"];
    expect(checkGrants(wider)).toMatchObject({
      status: "failed",
      detail: "grants differ: cp_job tables processing_job",
    });
    expect(EXPECTED_GRANTS.cp_job.updates.processing_job).not.toContain("stop_requested");
    expect(EXPECTED_GRANTS.cp_operations.updates.processing_job).not.toContain("started_at");
  });

  it("reports a refused plain connection as passed, and an accepted or unreachable one as failed", () => {
    expect(checkPlainConnection("refused").status).toBe("passed");
    expect(checkPlainConnection("accepted").status).toBe("failed");
    expect(checkPlainConnection("unreachable").status).toBe("failed");
  });

  it("checks the worker's configuration: launch, telemetry off, time scale 1, process worker", () => {
    expect(checkWorkerConfig(LAUNCH_WORKER).status).toBe("passed");
    expect(checkWorkerConfig({ ...LAUNCH_WORKER, CASE_PROCESSING_TIME_SCALE: "1" }).status).toBe(
      "passed",
    );
    const wrong = checkWorkerConfig({
      APP_BUILD_PROFILE: "skeleton",
      CASE_PROCESSING_TIME_SCALE: "0.1",
      CASE_PROCESSING_PROCESS: "app",
    });
    expect(wrong.status).toBe("failed");
    expect(wrong.detail.split("; ")).toHaveLength(4);
  });

  it("runs every check, keeps going past a broken reader, and formats a report with no ID", async () => {
    const deps: PostDeployDeps = {
      environment: "staging",
      profile: "launch",
      deployStartedAt: T0,
      newWorkerStartedAt: T0 + 10 * SEC,
      configuredWorkers: 1,
      expectedJobs: [{ name: "session-idle-sweep", intervalMs: MIN }],
      processingStatus: async ({ origin }) => (origin === "foreign" ? 403 : 401),
      eventsSince: async () => gauges(T0, 5),
      probe: async () => ({ ok: true, at: T0 }),
      readRunRows: async () => [{ name: "session-idle-sweep", lastStartedAt: T0 + 20 * SEC }],
      readCatalogue: async () => goodCatalogue(),
      plainAttempt: async () => "refused",
      workerEnv: LAUNCH_WORKER,
      now: () => T0 + 5 * MIN,
      sleep: async () => undefined,
    };
    const staging = await runPostDeployChecks(deps);
    expect(staging.checks.map((c) => c.status)).toEqual([
      "passed",
      "passed",
      "passed",
      "passed",
      "blocked",
      "passed",
      "passed",
      "passed",
      "passed",
    ]);
    expect(staging.passed).toBe(true);
    const production = await runPostDeployChecks({ ...deps, environment: "production" });
    expect(production.passed).toBe(false);
    const broken = await runPostDeployChecks({
      ...deps,
      readCatalogue: async () => {
        throw Object.assign(new Error("synthetic"), { code: "ECONNREFUSED" });
      },
    });
    expect(broken.checks.filter((c) => c.status === "failed").map((c) => c.detail)).toEqual([
      "the check could not run (ECONNREFUSED)",
      "the check could not run (ECONNREFUSED)",
    ]);
    const text = formatReport(staging);
    expect(text).toContain("blocked probe first look: " + PROBE_BLOCKED);
    expect(text.split("\n").at(-1)).toBe("post-deploy checks passed (staging)");
  });
});

describe("the start-first deploy step", () => {
  const DEPLOY = T0;
  const NEW = "r-2026-12-25";
  const oldRow: HeartbeatRow = {
    workerId: "w-old",
    release: "r-2026-12-20",
    startedAt: T0 - 60 * MIN,
    registeredAt: T0 - 60 * MIN,
    beatAt: T0 + 50 * SEC,
  };
  const newRow: HeartbeatRow = {
    workerId: "w-new",
    release: NEW,
    startedAt: T0 + 10 * SEC,
    registeredAt: T0 + 12 * SEC,
    beatAt: T0 + 40 * SEC,
  };

  /** A clock and sleep that move together. */
  function time(start = T0 + 20 * SEC) {
    let now = start;
    return { now: () => now, sleep: async (ms: number) => void (now += ms) };
  }

  it("never passes the old worker's row, nor an unregistered or stale new row", () => {
    const expect_ = { release: NEW, deployStartedAt: DEPLOY, now: T0 + MIN };
    expect(isNewWorkerRow(oldRow, expect_)).toBe(false);
    expect(isNewWorkerRow({ ...oldRow, release: NEW }, expect_)).toBe(false);
    expect(isNewWorkerRow(newRow, expect_)).toBe(true);
    const { registeredAt: _unused, ...unregistered } = newRow;
    expect(isNewWorkerRow(unregistered, expect_)).toBe(false);
    expect(isNewWorkerRow(newRow, { ...expect_, now: newRow.beatAt + 90 * SEC })).toBe(false);
  });

  it("signals the old worker once the new worker's row passes", async () => {
    const clock = time();
    const signalOld = jest.fn(async () => undefined);
    let reads = 0;
    const outcome = await startFirstDeploy({
      release: NEW,
      deployStartedAt: DEPLOY,
      readRows: async () => (++reads < 3 ? [oldRow] : [oldRow, newRow]),
      signalOld,
      ...clock,
    });
    expect(outcome).toEqual({ ok: true, workerId: "w-new", startedAt: newRow.startedAt });
    expect(signalOld).toHaveBeenCalledTimes(1);
    expect(reads).toBe(3);
  });

  it("fails the deploy after 3 minutes without the new row, and leaves the old worker running", async () => {
    const clock = time();
    const signalOld = jest.fn(async () => undefined);
    const outcome = await startFirstDeploy({
      release: NEW,
      deployStartedAt: DEPLOY,
      readRows: async () => [oldRow],
      signalOld,
      ...clock,
    });
    expect(outcome.ok).toBe(false);
    expect(signalOld).not.toHaveBeenCalled();
    expect(clock.now() - (T0 + 20 * SEC)).toBe(3 * MIN);
    const unreadable = await startFirstDeploy({
      release: NEW,
      deployStartedAt: DEPLOY,
      readRows: async () => {
        throw new Error("synthetic");
      },
      signalOld,
      ...time(),
    });
    expect(unreadable).toEqual({
      ok: false,
      reason: "the heartbeat rows could not be read; the old worker keeps running",
    });
    expect(
      (
        await startFirstDeploy({
          release: "bad tag!",
          deployStartedAt: DEPLOY,
          readRows: async () => [],
          signalOld,
          ...time(),
        })
      ).ok,
    ).toBe(false);
  });
});

describe("the release gate (cicd-pipeline section 3)", () => {
  const HEAD = "a".repeat(40);
  const CHANGE = "b".repeat(40);
  const evidence = (over: Partial<ReleaseEvidence> = {}): ReleaseEvidence => ({
    releaseCommit: HEAD,
    markerTest: { commit: HEAD, passed: true },
    nightly: { commit: HEAD, passed: true },
    lastProcessingChange: CHANGE,
    timing: { needed: true, run: { commit: HEAD, passed: true } },
    ...over,
  });
  const env = { APP_BUILD_PROFILE: "launch" };
  const deps = {
    env,
    isAncestorOrSame: (a: string, c: string) => a === CHANGE && c === HEAD,
    allowList: APPROVED,
  };

  it("passes when every check passes", () => {
    expect(releaseGate(evidence(), deps)).toEqual({ pass: true, reasons: [] });
    expect(releaseGate(evidence({ timing: { needed: false } }), deps).pass).toBe(true);
  });

  it("refuses a production tag while no reader is approved in launch (Q3 A)", () => {
    const answer = releaseGate(evidence(), { env, isAncestorOrSame: deps.isAncestorOrSame });
    expect(answer.pass).toBe(false);
    expect(answer.reasons).toEqual([
      "no reader is approved in `launch` (ADAPTER_ALLOW_LIST.launch is empty)",
    ]);
  });

  it("refuses without the marker test on the release commit, or with a stale or failed nightly", () => {
    expect(
      releaseGate(evidence({ markerTest: { commit: CHANGE, passed: true } }), deps).reasons,
    ).toEqual(["the marker test did not pass on the release commit"]);
    const { markerTest: _m, ...noMarker } = evidence();
    expect(releaseGate(noMarker, deps).pass).toBe(false);
    expect(
      releaseGate(evidence({ nightly: { commit: CHANGE.replace(/b/g, "c"), passed: true } }), deps)
        .reasons,
    ).toEqual([
      "the last nightly real-timing run is older than the last change to case-processing paths",
    ]);
    expect(
      releaseGate(evidence({ nightly: { commit: HEAD, passed: false } }), deps).reasons,
    ).toEqual(["the last nightly real-timing run did not pass"]);
  });

  it("refuses when the timing tests are needed and did not pass", () => {
    expect(
      releaseGate(
        evidence({ timing: { needed: true, run: { commit: HEAD, passed: false } } }),
        deps,
      ).reasons,
    ).toEqual(["the timing tests are needed and did not pass"]);
    expect(releaseGate(evidence({ timing: { needed: true } }), deps).pass).toBe(false);
  });

  it("refuses production settings out of range, a time scale other than 1, or another profile", () => {
    const answer = (e: Record<string, string>) => releaseGate(evidence(), { ...deps, env: e });
    expect(answer({ APP_BUILD_PROFILE: "skeleton" }).reasons).toEqual([
      "APP_BUILD_PROFILE is not launch",
    ]);
    expect(answer({ ...env, CASE_PROCESSING_TIME_SCALE: "0.1" }).reasons[0]).toBe(
      "CASE_PROCESSING_TIME_SCALE is not 1",
    );
    expect(answer({ ...env, CASE_PROCESSING_DRAIN_SECONDS: "20" }).pass).toBe(false);
    expect(
      answer({
        ...env,
        CASE_PROCESSING_MAX_CONCURRENT_JOBS: "4",
        CASE_PROCESSING_OPERATIONS_DATABASE_URL: "postgres://synthetic",
      }).pass,
    ).toBe(true);
  });

  it("refuses evidence that names something other than a commit hash, and an unreadable file", () => {
    expect(releaseGate(evidence({ releaseCommit: "main" }), deps).reasons).toEqual([
      "the release evidence names a commit that is not a commit hash",
    ]);
    expect(readEvidence("/nonexistent/release-evidence.json")).toBeUndefined();
  });

  it("answers ancestry from git: the parent commit is an ancestor of HEAD, not the reverse", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "cp-gate-"));
    try {
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-c", "user.name=synthetic", "-c", "user.email=synthetic@example.invalid", ...args],
          {
            cwd: repo,
            stdio: "ignore",
          },
        );
      git("init", "-q");
      git("commit", "-q", "--allow-empty", "-m", "first");
      git("commit", "-q", "--allow-empty", "-m", "second");
      expect(gitIsAncestorOrSame("HEAD~1", "HEAD", repo)).toBe(true);
      expect(gitIsAncestorOrSame("HEAD", "HEAD", repo)).toBe(true);
      expect(gitIsAncestorOrSame("HEAD", "HEAD~1", repo)).toBe(false);
      expect(gitIsAncestorOrSame("not-a-commit", "HEAD", repo)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
