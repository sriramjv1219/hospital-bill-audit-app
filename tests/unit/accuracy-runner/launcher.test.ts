// The accuracy launcher and make-set (accuracy-runner plan Step 12), on a temporary git repository
// with Docker replaced by a fake command runner. Every bill and result is made up for software tests,
// and every folder is under the OS temp folder.
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setLogDestination } from "@/contracts/server/log/logger";
import { canonicalJsonBytes } from "@/scripts/lib/canonical-json";
import { makeSet, parseMakeSetArgs } from "@/scripts/accuracy/make-set";
import {
  EXIT_FAILED,
  EXIT_OK,
  EXIT_SOME_REFUSED,
  dockerfileNodeVersions,
  gitState,
  launch,
  parseLauncherArgs,
  repositoryRoot,
  runCommand,
  billAnalysisCheckClasses,
  type CommandRunner,
} from "@/units/accuracy-runner/launcher/main";
import {
  buildArgs,
  imageTag,
  isolationArgs,
  runArgs,
} from "@/units/accuracy-runner/launcher/isolation";
import { overlapsRepository, safeFolder } from "@/units/accuracy-runner/launcher/paths";
import {
  checksBelowTarget,
  classMapOf,
  printSummary,
} from "@/units/accuracy-runner/launcher/summary";
import { Manifest } from "@/units/accuracy-runner/shared/manifest";

jest.setTimeout(60_000);

const CANARY = "CANARY-LAUNCH-7310";
const RUN_ID = "arn_launcherTestRun0000001";
const NODE = "24.19.0";

let root: string;
let repo: string;
let lines: string[];

const git = (...args: string[]) =>
  runCommand(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: repo },
  );

async function makeRepo(dockerfile = `FROM node:${NODE}-slim AS build\nFROM node:${NODE}-slim\n`) {
  await mkdir(path.join(repo, "accuracy-runner"), { recursive: true });
  await writeFile(path.join(repo, ".nvmrc"), `v${NODE}\n`);
  await writeFile(path.join(repo, "accuracy-runner", "Dockerfile"), dockerfile);
  expect((await git("init", "-q")).code).toBe(0);
  expect((await git("add", "-A")).code).toBe(0);
  expect((await git("commit", "-q", "-m", "synthetic")).code).toBe(0);
  return (await git("rev-parse", "HEAD")).stdout.trim();
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "accuracy-launcher-"));
  repo = path.join(root, "repo");
  await mkdir(repo);
  lines = [];
  setLogDestination({ write: (line: string) => void lines.push(line) } as never);
});
afterEach(async () => {
  setLogDestination(undefined);
  await rm(root, { recursive: true, force: true });
});

function validResult(runId: string) {
  return {
    schemaVersion: 1,
    runId,
    ranAt: "2026-12-07T10:00:00.000Z",
    readerName: "recorded-output",
    readerVersion: "1",
    promptOrModelVersion: "models-0123456789abcdef",
    ruleLibraryVersion: "rules-1",
    referenceDataVersions: {},
    serviceApproved: false,
    perBill: [],
    lineAccuracyPdf: 1,
    lineAccuracyPhoto: 0,
    perCheck: [
      {
        checkId: "chk_cal-01",
        billsWithError: 2,
        billsWithout: 4,
        precision: 0.5,
        missedIssueRate: 0,
      },
      {
        checkId: "chk_dup-01",
        billsWithError: 1,
        billsWithout: 5,
        precision: 1,
        missedIssueRate: 0,
      },
      {
        checkId: "chk_dup-03",
        billsWithError: 3,
        billsWithout: 3,
        precision: 0.7,
        missedIssueRate: 0,
      },
      {
        checkId: "chk_cal-03",
        billsWithError: 1,
        billsWithout: 5,
        precision: 0.95,
        missedIssueRate: 0,
      },
      {
        checkId: "chk_pkg-02",
        billsWithError: 1,
        billsWithout: 5,
        precision: 0.8,
        missedIssueRate: 0,
      },
      {
        checkId: "chk_los-01",
        billsWithError: 0,
        billsWithout: 6,
        precision: 0,
        missedIssueRate: 0,
      },
    ],
    coverage: {
      byState: {},
      byHospitalType: {},
      byProcedure: {},
      byFormat: {},
      byCaptureQuality: {},
    },
  };
}

type Behaviour = {
  exit?: number;
  complete?: boolean;
  tamper?: boolean;
  buildExit?: number;
  writeCanary?: boolean;
};

/** A fake `docker`: records its calls; on `run` writes a result and run log into `/out`'s source. */
function fakeDocker(behaviour: Behaviour = {}) {
  const calls: string[][] = [];
  const run: CommandRunner = async (command, args, options) => {
    if (command !== "docker") return runCommand(command, args, options);
    calls.push([...args]);
    if (args[0] === "build") return { code: behaviour.buildExit ?? 0, stdout: "" };
    const mount = args.find((a) => a.endsWith(",dst=/out"));
    const runDir = mount!.replace(/^type=bind,src=/, "").replace(/,dst=\/out$/, "");
    const runId = args[args.indexOf("--run-id") + 1];
    const bytes = canonicalJsonBytes(validResult(runId));
    await writeFile(path.join(runDir, "accuracy-result.json"), bytes);
    await writeFile(path.join(runDir, "accuracy-result.json.partial"), "left over");
    await mkdir(path.join(runDir, "local-only"), { recursive: true });
    await writeFile(path.join(runDir, "local-only", "detail-report.json.partial"), "left over");
    const complete = behaviour.complete ?? true;
    const fingerprint = behaviour.tamper
      ? "f".repeat(64)
      : createHash("sha256").update(bytes).digest("hex");
    await writeFile(
      path.join(runDir, "run-log.json"),
      JSON.stringify({
        runId,
        complete,
        counts: { listed: 6, scored: 5, refused: 1, failed: 0 },
        reasons: { "not-synthetic": 1 },
        notMeasured: ["lineAccuracyPhoto"],
        features: {
          drugLines: { fraction: 0.9, measured: true },
          gstLines: { fraction: 0, measured: false },
        },
        ...(complete ? { fingerprint } : { failure: "internal-error" }),
        ...(behaviour.writeCanary ? { note: CANARY } : {}),
      }),
    );
    return { code: behaviour.exit ?? 0, stdout: CANARY };
  };
  return { run, calls };
}

async function folders() {
  const testSet = path.join(root, "set");
  const out = path.join(root, "out");
  await mkdir(testSet);
  await mkdir(out);
  const snapshot = path.join(root, "snapshot.json");
  await writeFile(snapshot, "{}");
  return { testSet, out, snapshot };
}

const argv = (f: { testSet: string; out: string; snapshot: string }, extra: string[] = []) => [
  "--test-set",
  f.testSet,
  "--snapshot",
  f.snapshot,
  "--out",
  f.out,
  ...extra,
];

const runFolder = (out: string) => path.join(out, "runs", RUN_ID);
const logged = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
const failures = () => logged().filter((l) => l.event === "accuracy.run.failed");

describe("git state and the image", () => {
  it("gives the commit and clean true on a clean checkout, clean false on a changed one", async () => {
    const commit = await makeRepo();
    expect(await gitState(repo, runCommand)).toEqual({ commit, clean: true });
    await writeFile(path.join(repo, "changed.txt"), "synthetic change");
    expect(await gitState(repo, runCommand)).toEqual({ commit, clean: false });
  });

  it("refuses when git cannot give a commit", async () => {
    expect(await gitState(repo, runCommand)).toBeUndefined();
    const fake: CommandRunner = async () => ({ code: 0, stdout: "not-a-commit" });
    expect(await gitState(repo, fake)).toBeUndefined();
    const statusFails: CommandRunner = async (_c, args) =>
      args[0] === "rev-parse" ? { code: 0, stdout: "a".repeat(40) } : { code: 128, stdout: "" };
    expect(await gitState(repo, statusFails)).toBeUndefined();
  });

  it("builds and runs the image tagged with the commit, passing the clean flag", async () => {
    const commit = await makeRepo();
    await writeFile(path.join(repo, "changed.txt"), "synthetic change");
    const f = await folders();
    const docker = fakeDocker();
    const code = await launch(argv(f), { repoRoot: repo, run: docker.run, newRunId: () => RUN_ID });
    expect(code).toBe(EXIT_OK);
    expect(docker.calls[0]).toEqual(buildArgs(repo, commit));
    expect(docker.calls[0]).toContain(`CODE_COMMIT=${commit}`);
    expect(docker.calls[0]).toContain(imageTag(commit));
    expect(imageTag(commit)).toBe(`accuracy-runner:${commit}`);
    const runCall = docker.calls[1];
    expect(runCall[runCall.indexOf("--commit") + 1]).toBe(commit);
    expect(runCall[runCall.indexOf("--clean") + 1]).toBe("false");
    expect(runCall).toContain(imageTag(commit));
  });

  it("refuses to build when the base image's Node version differs from .nvmrc", async () => {
    await makeRepo(`FROM node:${NODE}-slim AS build\nFROM node:24.18.0-slim\n`);
    const f = await folders();
    const docker = fakeDocker();
    expect(await launch(argv(f), { repoRoot: repo, run: docker.run })).toBe(EXIT_FAILED);
    expect(docker.calls).toEqual([]);
    expect(failures()).toEqual([expect.objectContaining({ reasonCode: "node-version-mismatch" })]);
  });

  it("refuses when the Dockerfile names no Node image or is missing", async () => {
    await makeRepo("FROM scratch\n");
    expect(await dockerfileNodeVersions(repo)).toEqual([]);
    const f = await folders();
    expect(await launch(argv(f), { repoRoot: repo, run: fakeDocker().run })).toBe(EXIT_FAILED);
    await rm(path.join(repo, "accuracy-runner"), { recursive: true });
    expect(await dockerfileNodeVersions(repo)).toEqual([]);
  });

  it("refuses when .nvmrc is missing or not an exact version", async () => {
    await makeRepo();
    const f = await folders();
    await writeFile(path.join(repo, ".nvmrc"), "lts/*\n");
    expect(await launch(argv(f), { repoRoot: repo, run: fakeDocker().run })).toBe(EXIT_FAILED);
    await rm(path.join(repo, ".nvmrc"));
    expect(await launch(argv(f), { repoRoot: repo, run: fakeDocker().run })).toBe(EXIT_FAILED);
    expect(failures().map((l) => l.reasonCode)).toEqual([
      "node-version-mismatch",
      "node-version-mismatch",
    ]);
  });

  it("stops when the build fails, starting no container", async () => {
    await makeRepo();
    const f = await folders();
    const docker = fakeDocker({ buildExit: 1 });
    expect(await launch(argv(f), { repoRoot: repo, run: docker.run })).toBe(EXIT_FAILED);
    expect(docker.calls).toHaveLength(1);
    expect(failures()).toEqual([expect.objectContaining({ reasonCode: "build-failed" })]);
  });

  it("finds the repository root with git", async () => {
    expect(await repositoryRoot()).toBeDefined();
    expect(await repositoryRoot(async () => ({ code: 128, stdout: "" }))).toBeUndefined();
  });
});

describe("paths", () => {
  it("refuses a test-set or output folder inside, equal to or above the repository", async () => {
    await makeRepo();
    const inside = path.join(repo, "inside");
    await mkdir(inside);
    for (const bad of [repo, inside, root]) {
      expect(await safeFolder(bad, repo)).toBeUndefined();
    }
    const f = await folders();
    for (const args of [
      argv({ ...f, testSet: inside }),
      argv({ ...f, out: repo }),
      argv({ ...f, out: root }),
    ]) {
      const docker = fakeDocker();
      expect(await launch(args, { repoRoot: repo, run: docker.run })).toBe(EXIT_FAILED);
      expect(docker.calls).toEqual([]);
    }
    expect(failures().map((l) => l.reasonCode)).toEqual([
      "unsafe-path",
      "unsafe-path",
      "unsafe-path",
    ]);
  });

  it("refuses a folder that reaches the repository through a link", async () => {
    await makeRepo();
    await mkdir(path.join(repo, "inside"));
    const link = path.join(root, "link-to-inside");
    await symlink(path.join(repo, "inside"), link);
    expect(await safeFolder(link, repo)).toBeUndefined();
    const f = await folders();
    expect(await launch(argv({ ...f, out: link }), { repoRoot: repo, run: fakeDocker().run })).toBe(
      EXIT_FAILED,
    );
  });

  it("accepts a folder beside the repository and refuses missing paths and commas", async () => {
    await makeRepo();
    const f = await folders();
    expect(await safeFolder(f.testSet, repo)).toBe(await safeFolder(f.testSet, repo));
    expect(await safeFolder(f.testSet, repo)).toBeDefined();
    expect(await safeFolder(path.join(root, "missing"), repo)).toBeUndefined();
    const comma = path.join(root, "a,b");
    await mkdir(comma);
    expect(await safeFolder(comma, repo)).toBeUndefined();
    expect(overlapsRepository("/x/y", "/x/yz")).toBe(false);
    expect(
      await launch(argv({ ...f, snapshot: path.join(root, "nope.json") }), {
        repoRoot: repo,
        run: fakeDocker().run,
      }),
    ).toBe(EXIT_FAILED);
    expect(failures().map((l) => l.reasonCode)).toEqual(["bad-snapshot"]);
  });
});

describe("arguments", () => {
  it("parses the launcher arguments and refuses missing, repeated or unknown ones", () => {
    const f = { testSet: "/a", snapshot: "/b", out: "/c" };
    expect(parseLauncherArgs(argv(f))).toEqual(f);
    expect(parseLauncherArgs(argv(f, ["--readers", "2"]))).toEqual({ ...f, readers: 2 });
    expect(parseLauncherArgs(argv(f, ["--readers", "0"]))).toBeUndefined();
    expect(parseLauncherArgs(argv(f, ["--out", "/d"]))).toBeUndefined();
    expect(parseLauncherArgs(argv(f, ["--secret", "x"]))).toBeUndefined();
    expect(parseLauncherArgs(["--test-set"])).toBeUndefined();
    expect(parseLauncherArgs(["--test-set", "/a"])).toBeUndefined();
  });

  it("logs bad-arguments and builds nothing", async () => {
    const docker = fakeDocker();
    expect(await launch(["--nope"], { repoRoot: repo, run: docker.run })).toBe(EXIT_FAILED);
    expect(docker.calls).toEqual([]);
    expect(failures()).toEqual([expect.objectContaining({ reasonCode: "bad-arguments" })]);
  });

  it("passes the reader count on only when set", async () => {
    await makeRepo();
    const f = await folders();
    const docker = fakeDocker();
    await launch(argv(f, ["--readers", "3"]), { repoRoot: repo, run: docker.run });
    expect(docker.calls[1].slice(-2)).toEqual(["--readers", "3"]);
  });
});

describe("isolation", () => {
  it("is exactly the list in security-design section 1", () => {
    const input = { testSet: "/t", snapshot: "/s.json", runDir: "/o/runs/r1", runId: "r1" };
    expect(isolationArgs(input)).toEqual([
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--label",
      "accuracy-run=r1",
      "--mount",
      "type=bind,src=/t,dst=/test-set,readonly",
      "--mount",
      "type=bind,src=/s.json,dst=/snapshot.json,readonly",
      "--mount",
      "type=bind,src=/o/runs/r1,dst=/out",
      "--tmpfs",
      "/reader-tmp",
    ]);
    const commit = "c".repeat(40);
    expect(runArgs({ ...input, commit, clean: true })).toEqual([
      "run",
      ...isolationArgs(input),
      `accuracy-runner:${commit}`,
      "--run-id",
      "r1",
      "--commit",
      commit,
      "--clean",
      "true",
    ]);
  });

  it("is what the launcher passes to docker run, with real paths and no environment", async () => {
    const commit = await makeRepo();
    const f = await folders();
    const docker = fakeDocker();
    await launch(argv(f), { repoRoot: repo, run: docker.run, newRunId: () => RUN_ID });
    const out = await realpath(f.out);
    expect(docker.calls[1]).toEqual(
      runArgs({
        testSet: await realpath(f.testSet),
        snapshot: await realpath(f.snapshot),
        runDir: path.join(out, "runs", RUN_ID),
        runId: RUN_ID,
        commit,
        clean: true,
      }),
    );
    expect(docker.calls[1]).not.toContain("--env");
    expect(docker.calls[1]).not.toContain("-e");
  });
});

describe("accepting the result", () => {
  async function launched(behaviour: Behaviour) {
    await makeRepo();
    const f = await folders();
    const code = await launch(argv(f), {
      repoRoot: repo,
      run: fakeDocker(behaviour).run,
      newRunId: () => RUN_ID,
    });
    return { code, dir: runFolder(f.out) };
  }
  const leftovers = async (dir: string) => [
    ...(await readdir(dir)).filter((n) => n.startsWith("accuracy-result")),
    ...(await readdir(path.join(dir, "local-only"))).filter((n) => n.endsWith(".partial")),
  ];

  it("accepts exit 0 or 2 with a complete log and a matching fingerprint", async () => {
    const a = await launched({ exit: 0 });
    expect(a.code).toBe(EXIT_OK);
    expect(await readdir(a.dir)).toContain("accuracy-result.json");
    await rm(root, { recursive: true, force: true });
    root = await mkdtemp(path.join(os.tmpdir(), "accuracy-launcher-"));
    repo = path.join(root, "repo");
    await mkdir(repo);
    const b = await launched({ exit: 2 });
    expect(b.code).toBe(EXIT_SOME_REFUSED);
  });

  it.each([
    ["an exit code other than 0 or 2", { exit: 1 }],
    ["a run log that is not complete", { complete: false }],
    ["a fingerprint mismatch", { tamper: true }],
  ])("deletes the result file and every .partial, and exits 1, on %s", async (_name, b) => {
    const r = await launched(b);
    expect(r.code).toBe(EXIT_FAILED);
    expect(await leftovers(r.dir)).toEqual([]);
    expect(failures()).toEqual([
      expect.objectContaining({ runId: RUN_ID, reasonCode: "result-rejected" }),
    ]);
  });

  it("rejects a result file the shared schema refuses, even with a matching fingerprint", async () => {
    await makeRepo();
    const f = await folders();
    const base = fakeDocker();
    const run: CommandRunner = async (command, args, options) => {
      const answer = await base.run(command, args, options);
      if (args[0] !== "run") return answer;
      const dir = runFolder(f.out);
      const bytes = Buffer.from(JSON.stringify({ ...validResult(RUN_ID), extra: CANARY }));
      await writeFile(path.join(dir, "accuracy-result.json"), bytes);
      const runLog = JSON.parse(await readFile(path.join(dir, "run-log.json"), "utf8"));
      runLog.fingerprint = createHash("sha256").update(bytes).digest("hex");
      await writeFile(path.join(dir, "run-log.json"), JSON.stringify(runLog));
      return answer;
    };
    expect(await launch(argv(f), { repoRoot: repo, run, newRunId: () => RUN_ID })).toBe(
      EXIT_FAILED,
    );
    expect(await readdir(runFolder(f.out))).not.toContain("accuracy-result.json");
  });

  it("logs the clean-up with the prune-skipped reason when the manifest is bad", async () => {
    await makeRepo();
    const f = await folders();
    await writeFile(path.join(f.testSet, "manifest.json"), "{not json");
    await launch(argv(f), { repoRoot: repo, run: fakeDocker().run, newRunId: () => RUN_ID });
    expect(logged().find((l) => l.event === "accuracy.cleanup")).toMatchObject({
      reasonCode: "prune-skipped-bad-manifest",
    });
  });
});

describe("the summary", () => {
  it("lists not-measured figures and checks, and stays-in-shadow checks, with no canary", async () => {
    await makeRepo();
    const f = await folders();
    const code = await launch(argv(f), {
      repoRoot: repo,
      run: fakeDocker({ writeCanary: true }).run,
      newRunId: () => RUN_ID,
    });
    expect(code).toBe(EXIT_OK);
    const all = logged();
    const text = lines.join("\n");
    expect(text).not.toContain(CANARY);
    expect(all).toContainEqual(
      expect.objectContaining({
        event: "accuracy.summary.figure",
        figure: "lineAccuracyPhoto",
        reasonCode: "not-measured",
      }),
    );
    expect(all).toContainEqual(
      expect.objectContaining({
        event: "accuracy.summary.figure",
        figure: "lineAccuracyPdf",
        fraction: 1,
      }),
    );
    expect(all).toContainEqual(
      expect.objectContaining({
        event: "accuracy.summary.check",
        checkId: "chk_los-01",
        reasonCode: "not-measured",
      }),
    );
    expect(all).toContainEqual(
      expect.objectContaining({
        event: "accuracy.summary.check",
        checkId: "chk_cal-01",
        reasonCode: "stays-in-shadow",
      }),
    );
    // The classes come from bill-analysis's own checkClasses (Q8 B): CAL-01 is Likely error at
    // 50% (< 90%), DUP-03 Worth asking at 70% (< 75%); CAL-03 at 95% and PKG-02 (Worth asking)
    // at 80% pass; LOS-01 is not measured, so not judged; DUP-01 decides per result: no class.
    const shadow = all
      .filter((l) => l.reasonCode === "stays-in-shadow")
      .map((l) => l.checkId)
      .sort();
    expect(shadow).toEqual(["chk_cal-01", "chk_dup-03"]);
    expect(all.filter((l) => l.reasonCode === "no-class").map((l) => l.checkId)).toEqual([
      "chk_dup-01",
    ]);
    expect(all).toContainEqual(
      expect.objectContaining({
        event: "accuracy.summary.count",
        reasonCode: "not-synthetic",
        count: 1,
      }),
    );
    const resultLine = all.find((l) => l.event === "accuracy.summary.result");
    expect(resultLine).toMatchObject({
      runId: RUN_ID,
      filePath: path.join(
        runFolder(await safeFolder(f.out, repo).then((p) => p!)),
        "accuracy-result.json",
      ),
    });
    expect(resultLine?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns what it listed, judging by bill-analysis's classes and listing no class", async () => {
    const result = validResult("r1") as never;
    const classes = await billAnalysisCheckClasses();
    if (!classes.ok) throw new Error(classes.error.code);
    const summary = printSummary({
      runLog: {
        runId: "r1",
        counts: { listed: 1, scored: 1, refused: 0, failed: 0 },
        reasons: {},
        notMeasured: ["lineAccuracyPhoto", "feature:gstLines"],
        features: {
          gstLines: { fraction: 0, measured: false },
          drugLines: { fraction: 1, measured: true },
        },
      },
      result,
      classes: classMapOf(classes.value),
      resultPath: "/tmp/r1/accuracy-result.json",
    });
    expect(summary).toEqual({
      notMeasured: ["lineAccuracyPhoto", "feature.gstLines"],
      staysInShadow: ["chk_cal-01", "chk_dup-03"],
      checksNotMeasured: ["chk_los-01"],
      noClass: ["chk_dup-01"],
    });
    const noClassMap = printSummary({
      runLog: {
        runId: "r2",
        counts: { listed: 0, scored: 0, refused: 0, failed: 0 },
        reasons: {},
        notMeasured: [],
        features: {},
      },
      result,
      classes: new Map(),
      resultPath: "/tmp/r2/accuracy-result.json",
    });
    expect(noClassMap.staysInShadow).toEqual([]);
    expect(noClassMap.noClass).toHaveLength(6);
    expect(checksBelowTarget((result as { perCheck: never }).perCheck, new Map())).toEqual([]);
    expect(lines.join("\n")).not.toContain("sha256");
  });
});

describe("check classes", () => {
  it("stops before building when bill-analysis's class lookup fails", async () => {
    await makeRepo();
    const f = await folders();
    const docker = fakeDocker();
    const code = await launch(argv(f), {
      repoRoot: repo,
      run: docker.run,
      checkClasses: async () => ({ ok: false, error: { code: "INTERNAL", message: "x" } }) as never,
    });
    expect(code).toBe(EXIT_FAILED);
    expect(docker.calls).toEqual([]);
    expect(failures()).toEqual([expect.objectContaining({ reasonCode: "internal-error" })]);
  });
});

describe("make-set", () => {
  it("writes a synthetic set whose manifest the shared schema accepts", async () => {
    const out = path.join(root, "made");
    const made = await makeSet(["--out", out, "--count", "6", "--seed", "7"], repo);
    if (!made.ok) throw new Error(made.reason);
    expect(made.testBillIds).toHaveLength(6);
    const manifest = Manifest.parse(
      JSON.parse(await readFile(path.join(out, "manifest.json"), "utf8")),
    );
    expect(manifest.testBillIds).toEqual(made.testBillIds);
    expect((await readdir(path.join(out, "bills"))).sort()).toEqual([...made.testBillIds].sort());
  });

  it("refuses a folder in, equal to or above the repository, including through a link", async () => {
    await mkdir(path.join(repo, "sub"));
    const link = path.join(root, "link");
    await symlink(repo, link);
    for (const out of [
      repo,
      path.join(repo, "new-set"),
      path.join(repo, "sub"),
      root,
      path.join(link, "x"),
    ]) {
      expect(await makeSet(["--out", out, "--count", "1", "--seed", "1"], repo)).toEqual({
        ok: false,
        reason: "unsafe-path",
      });
    }
    expect(await readdir(repo)).toEqual(["sub"]);
    expect(
      await makeSet(
        ["--out", path.join(root, "no", "parent"), "--count", "1", "--seed", "1"],
        repo,
      ),
    ).toEqual({ ok: false, reason: "unsafe-path" });
  });

  it("refuses a folder that already holds files, and bad arguments", async () => {
    const out = path.join(root, "full");
    await mkdir(out);
    await writeFile(path.join(out, "other.txt"), "synthetic");
    expect(await makeSet(["--out", out, "--count", "1", "--seed", "1"], repo)).toEqual({
      ok: false,
      reason: "not-empty",
    });
    expect(parseMakeSetArgs(["--out", "/x", "--count", "0", "--seed", "1"])).toBeUndefined();
    expect(parseMakeSetArgs(["--out", "/x", "--count", "1.5", "--seed", "1"])).toBeUndefined();
    expect(parseMakeSetArgs(["--out", "/x", "--count", "1"])).toBeUndefined();
    expect(parseMakeSetArgs(["--out", "/x", "--out", "/y"])).toBeUndefined();
    expect(parseMakeSetArgs(["--extra", "1"])).toBeUndefined();
    expect(parseMakeSetArgs(["--out", "/x", "--count", "99999", "--seed", "1"])).toBeUndefined();
    expect(parseMakeSetArgs(["--out", "/x", "--count", "2", "--seed", "3"])).toEqual({
      out: "/x",
      count: 2,
      seed: 3,
    });
    expect(await makeSet(["--bad"], repo)).toEqual({ ok: false, reason: "bad-arguments" });
  });
});
