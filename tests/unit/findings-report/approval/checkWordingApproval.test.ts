// The founder wording approval script (findings-report plan Step 24; cicd-pipeline section 2;
// NFR17.2; R-02, R-15, R-18). A fake git runner over a small linear history and recorded, made-up
// GitHub API answers; nothing reaches git or the network.
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  allPages,
  approvalProblem,
  checkCommit,
  FOUNDER_FILE,
  githubApi,
  isProtected,
  latestFounderReview,
  main,
  MISSING_APPROVAL,
  parseArgs,
  parseNameStatus,
  protectedPathsIn,
  readFounderId,
  readPreviousRecord,
  runRelease,
  runReport,
} from "@/scripts/check-wording-approval.mjs";

const GITHUB = path.resolve(__dirname, "../../../fixtures/synthetic/findings-report/github");
const recorded = (name: string) => JSON.parse(readFileSync(path.join(GITHUB, name), "utf8"));

const FOUNDER = 4242001;
const OTHER = 7777001;
const REPO = "synthetic-owner/synthetic-repo";
const C1 = "c0ffee0000000000000000000000000000000001";
const C2 = "c0ffee0000000000000000000000000000000002";
const C3 = "c0ffee0000000000000000000000000000000003";
const HEAD_41 = "head41b0000000000000000000000000000000000";
const HEAD_41_EARLIER = "head41a0000000000000000000000000000000000";
const FOUNDER_JSON = JSON.stringify({ schemaVersion: 1, githubAccountId: FOUNDER });
const PLACEHOLDER_JSON = JSON.stringify({
  schemaVersion: 1,
  githubAccountId: 0,
  placeholder: "PLACEHOLDER",
});

interface Commit {
  sha: string;
  changes: string;
  files?: Record<string, string>;
}

/** A linear history: each commit's parent is the one before it. */
class FakeRepo {
  constructor(
    readonly commits: Commit[],
    readonly tags: Record<string, string> = {},
  ) {}

  private index(ref: string): number {
    const sha = this.tags[ref] ?? (ref === "HEAD" ? this.commits.at(-1)!.sha : ref);
    const at = this.commits.findIndex((c) => c.sha === sha);
    if (at === -1) throw new Error(`unknown ref ${ref}`);
    return at;
  }

  private fileAt(ref: string, file: string): string {
    for (let i = this.index(ref); i >= 0; i -= 1) {
      const files = this.commits[i].files;
      if (files && file in files) return files[file];
    }
    throw new Error(`fatal: path '${file}' does not exist in '${ref}'`);
  }

  git = (args: string[]): string => {
    const [cmd, ...rest] = args;
    const last = rest.at(-1)!;
    if (cmd === "rev-parse") return `${this.commits[this.index(last)].sha}\n`;
    if (cmd === "show") {
      const colon = last.indexOf(":");
      return this.fileAt(last.slice(0, colon), last.slice(colon + 1));
    }
    if (cmd === "tag") {
      const parent = this.index(rest[3].replace(/\^1$/, ""));
      return Object.entries(this.tags)
        .filter(([, sha]) => this.index(sha) <= parent)
        .sort((a, b) => this.index(b[1]) - this.index(a[1]))
        .map(([name]) => `${name}\n`)
        .join("");
    }
    if (cmd === "rev-list" && rest[0] === "--parents") {
      const i = this.index(last);
      return `${[this.commits[i].sha, ...(i > 0 ? [this.commits[i - 1].sha] : [])].join(" ")}\n`;
    }
    if (cmd === "rev-list" && rest[0] === "--max-parents=0") return `${this.commits[0].sha}\n`;
    if (cmd === "rev-list" && rest[0] === "--reverse") {
      const [from, to] = last.includes("..") ? last.split("..") : [undefined, last];
      const start = from === undefined ? 0 : this.index(from) + 1;
      return this.commits
        .slice(start, this.index(to) + 1)
        .map((c) => `${c.sha}\n`)
        .join("");
    }
    if (cmd === "diff-tree" || cmd === "diff") return this.commits[this.index(last)].changes;
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

/** The standard history: c1 adds founder.json (tagged v1), c2 changes wording, c3 is unprotected. */
function history(overrides: { c2Changes?: string; founderAtTag?: string } = {}) {
  return new FakeRepo(
    [
      {
        sha: C1,
        changes: `A\t${FOUNDER_FILE}\nA\tunits/findings-report/wording/labels.ts\n`,
        files: { [FOUNDER_FILE]: overrides.founderAtTag ?? FOUNDER_JSON },
      },
      {
        sha: C2,
        changes: overrides.c2Changes ?? "M\tunits/findings-report/wording/labels.ts\n",
        files: { [FOUNDER_FILE]: FOUNDER_JSON },
      },
      { sha: C3, changes: "M\tapp/report/page.tsx\n" },
    ],
    { v1: C1 },
  );
}

type Answers = Record<string, unknown>;

/** A fake API: answers by path (query removed); a list answers page 1 only. */
function fakeApi(answers: Answers) {
  const calls: string[] = [];
  const api = async (p: string) => {
    calls.push(p);
    const [route, query = ""] = p.split("?");
    if (!(route in answers)) throw new Error(`GitHub API ${route} answered 404`);
    const answer = answers[route];
    const page = Number(/(?:^|&)page=(\d+)/.exec(query)?.[1] ?? "1");
    if (Array.isArray(answer) && page > 1) return [];
    return structuredClone(answer);
  };
  return { api, calls };
}

/** The recorded answers for c2's pull request 41, with one change applied. */
function answersFor(
  change: {
    pulls?: (p: Record<string, unknown>[]) => unknown;
    reviews?: (r: unknown[]) => unknown;
  } = {},
): Answers {
  const pulls = recorded("commit-pulls.json");
  const reviews = recorded("pull-reviews.json");
  return {
    [`/repos/${REPO}/commits/${C2}/pulls`]: change.pulls ? change.pulls(pulls) : pulls,
    [`/repos/${REPO}/pulls/41/reviews`]: change.reviews ? change.reviews(reviews) : reviews,
    // c1, the commit that added founder.json, came from pull request 40.
    [`/repos/${REPO}/commits/${C1}/pulls`]: [
      {
        number: 40,
        state: "closed",
        merged_at: "2026-11-20T10:00:00Z",
        base: { ref: "main" },
        head: { sha: "head40" },
        merge_commit_sha: C1,
      },
    ],
    [`/repos/${REPO}/pulls/40/reviews`]: [
      { user: { id: FOUNDER }, state: "APPROVED", commit_id: "head40", submitted_at: "2026-11-20" },
    ],
  };
}

const hash = (c: string) => c.repeat(64);
const RECORD = JSON.stringify({
  tag: "v1",
  wordingApproval: {
    founderGithubAccountId: FOUNDER,
    hashes: { workflow: hash("a"), script: hash("b"), founder: hash("c") },
  },
});

async function release(repo: FakeRepo, answers: Answers, record: string | null = RECORD) {
  const { api } = fakeApi(answers);
  return runRelease(
    { repo: REPO, releaseCommit: C3, previousRecord: "release/records/v1.json" },
    {
      git: repo.git,
      api,
      readText: () => {
        if (record === null) throw new Error("ENOENT");
        return record;
      },
    },
  );
}

describe("protected paths and git changes", () => {
  it("covers the wording folder, the founder file, the script, the release workflow and CODEOWNERS", () => {
    expect(isProtected("units/findings-report/wording/labels.ts")).toBe(true);
    expect(isProtected("units/findings-report/wording/letters/templates.ts")).toBe(true);
    expect(isProtected(FOUNDER_FILE)).toBe(true);
    expect(isProtected("scripts/check-wording-approval.mjs")).toBe(true);
    expect(isProtected(".github/workflows/release.yml")).toBe(true);
    expect(isProtected(".github/CODEOWNERS")).toBe(true);
    expect(isProtected("units/findings-report/wordingx.ts")).toBe(false);
    expect(isProtected(".github/workflows/checks.yml")).toBe(false);
  });

  it("reads both paths of a rename", () => {
    const changes = parseNameStatus(
      "R100\tunits/findings-report/wording/old.ts\tunits/findings-report/archive/old.ts\nM\tapp/x.ts\n",
    );
    expect(changes[0]).toEqual({
      status: "R",
      paths: ["units/findings-report/wording/old.ts", "units/findings-report/archive/old.ts"],
    });
    expect(protectedPathsIn(changes)).toEqual(["units/findings-report/wording/old.ts"]);
  });
});

describe("the founder ID (plan Q6)", () => {
  it("accepts a positive numeric ID and refuses the placeholder and bad values", () => {
    expect(readFounderId(FOUNDER_JSON)).toEqual({ ok: true, id: FOUNDER });
    expect(readFounderId(PLACEHOLDER_JSON)).toMatchObject({ ok: false });
    expect(readFounderId(JSON.stringify({ githubAccountId: 0 }))).toMatchObject({ ok: false });
    expect(readFounderId(JSON.stringify({ githubAccountId: -5 }))).toMatchObject({ ok: false });
    expect(readFounderId(JSON.stringify({ githubAccountId: "4242001" }))).toMatchObject({
      ok: false,
    });
    expect(readFounderId("{not json")).toMatchObject({ ok: false });
    expect(readFounderId(null)).toMatchObject({ ok: false });
  });

  it("the shipped founder.json is the refused placeholder", () => {
    const shipped = readFileSync(path.resolve(__dirname, "../../../..", FOUNDER_FILE), "utf8");
    expect(readFounderId(shipped)).toMatchObject({ ok: false });
  });
});

describe("the review rule (rules 5 and 6)", () => {
  const reviews = recorded("pull-reviews.json");

  it("takes the founder's latest deciding review and ignores comments", () => {
    expect(latestFounderReview(reviews, FOUNDER)).toMatchObject({ id: 9003, state: "APPROVED" });
    expect(approvalProblem(reviews, FOUNDER, HEAD_41)).toBeNull();
    expect(approvalProblem([], FOUNDER, HEAD_41)).toMatch(/not approved/);
  });
});

describe("release mode: the passing case", () => {
  it("passes when every protected commit has the founder's approval on its pull request's head", async () => {
    const { ok, report } = await release(history(), answersFor());
    expect(report.problems).toEqual([]);
    expect(ok).toBe(true);
    expect(report.previousTag).toBe("v1");
    expect(report.commits.map((c: { commit: string }) => c.commit)).toEqual([C2]);
    expect(report.commits[0]).toMatchObject({ ok: true, pull: 41 });
    expect(report.founderGithubAccountId).toBe(FOUNDER);
    expect(Object.keys(report.hashes)).toEqual(["workflow", "script", "founder"]);
    expect(report.changedSincePrevious).toEqual({ workflow: true, script: true, founder: true });
  });
});

describe("release mode: the nine failure cases", () => {
  const cases: [string, Parameters<typeof answersFor>[0], RegExp, string?][] = [
    [
      "an open or unmerged pull request",
      { pulls: (p) => [{ ...p[0], state: "open", merged_at: null }] },
      /is not merged/,
    ],
    [
      "another base branch",
      { pulls: (p) => [{ ...p[0], base: { ref: "develop" } }] },
      /merged into develop, not main/,
    ],
    [
      "a merge commit that does not match",
      { pulls: (p) => [{ ...p[0], merge_commit_sha: "beef".repeat(10) }] },
      /merge commit is not/,
    ],
    [
      "a dismissed approval",
      {
        reviews: (r) =>
          (r as { id: number }[]).map((x) => (x.id === 9003 ? { ...x, state: "DISMISSED" } : x)),
      },
      /approval was dismissed/,
    ],
    [
      'a later "changes requested"',
      {
        reviews: (r) => [
          ...r,
          {
            id: 9005,
            user: { id: FOUNDER },
            state: "CHANGES_REQUESTED",
            commit_id: HEAD_41,
            submitted_at: "2026-12-01T09:50:00Z",
          },
        ],
      },
      /requests changes/,
    ],
    [
      "an approval on an earlier head commit",
      {
        reviews: (r) =>
          (r as { id: number }[]).map((x) =>
            x.id === 9003 ? { ...x, commit_id: HEAD_41_EARLIER } : x,
          ),
      },
      /earlier commit/,
    ],
    [
      "an approval from another account",
      {
        reviews: (r) =>
          (r as { id: number }[]).map((x) => (x.id === 9003 ? { ...x, user: { id: OTHER } } : x)),
      },
      /requests changes/,
    ],
    ["a direct push", { pulls: () => [] }, /direct push/],
    [
      "a rename out of the folder",
      { pulls: () => [] },
      /direct push/,
      "R100\tunits/findings-report/wording/labels.ts\tunits/findings-report/archive/labels.ts\n",
    ],
  ];

  // A rest parameter, so Jest never mistakes a missing fourth column for a `done` callback.
  it.each(cases)("fails on %s", async (...row) => {
    const [, change, reason, c2Changes] = row;
    const { ok, report } = await release(history({ c2Changes }), answersFor(change));
    expect(ok).toBe(false);
    expect(report.problems).toHaveLength(1);
    expect(report.problems[0]).toMatch(new RegExp(`^${C2}: `));
    expect(report.problems[0]).toMatch(reason);
    if (c2Changes)
      expect(report.commits[0].paths).toEqual(["units/findings-report/wording/labels.ts"]);
  });

  it("an approval from another account alone is no approval", async () => {
    const reviews = [
      { user: { id: OTHER }, state: "APPROVED", commit_id: HEAD_41, submitted_at: "2026-12-01" },
    ];
    const { api } = fakeApi(answersFor({ reviews: () => reviews }));
    const result = await checkCommit(api, REPO, C2, FOUNDER);
    expect(result).toMatchObject({ ok: false });
    expect(result.problems[0]).toMatch(/has not approved/);
  });
});

describe("release mode: the founder file and the previous record (R-15)", () => {
  it("refuses the placeholder ID at the last release tag", async () => {
    const { ok, report } = await release(
      history({ founderAtTag: PLACEHOLDER_JSON }),
      answersFor(),
      JSON.stringify({
        wordingApproval: {
          founderGithubAccountId: FOUNDER,
          hashes: { workflow: hash("a"), script: hash("b"), founder: hash("c") },
        },
      }),
    );
    expect(ok).toBe(false);
    expect(report.problems[0]).toMatch(/no baseline at v1: .*placeholder/);
  });

  it("fails closed when the previous record is missing, unreadable or incomplete", async () => {
    for (const record of [null, "{broken", JSON.stringify({ wordingApproval: {} })]) {
      const { ok, report } = await release(history(), answersFor(), record);
      expect(ok).toBe(false);
      expect(report.problems[0]).toMatch(/previous release record/);
    }
    expect(readPreviousRecord(undefined)).toMatchObject({ ok: false });
    expect(
      readPreviousRecord("r.json", () =>
        JSON.stringify({ wordingApproval: { hashes: JSON.parse(RECORD).wordingApproval.hashes } }),
      ),
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/founder ID/) });
  });

  it("fails when founder.json at the tag does not match the previous record", async () => {
    const other = JSON.parse(RECORD);
    other.wordingApproval.founderGithubAccountId = OTHER;
    const { ok, report } = await release(history(), answersFor(), JSON.stringify(other));
    expect(ok).toBe(false);
    expect(report.problems[0]).toMatch(/does not match the previous release record/);
  });

  it("fails closed when the GitHub API cannot be read", async () => {
    const out = { log: jest.fn(), error: jest.fn() };
    const code = await main(["--mode", "release", "--repo", REPO, "--release-commit", C3], {
      git: history().git,
      api: async () => {
        throw new Error("GitHub API answered 503");
      },
      readText: () => RECORD,
      out,
      env: {},
    });
    expect(code).toBe(1);
  });
});

describe("release mode: the first release (R-18)", () => {
  function firstRepo(founder = FOUNDER_JSON) {
    const repo = history();
    repo.commits[1].files = { [FOUNDER_FILE]: founder };
    return new FakeRepo(repo.commits, {});
  }

  it("checks every commit from the first, reads the ID at the release commit and shows the baseline", async () => {
    const { ok, report } = await release(firstRepo(), answersFor(), null);
    expect(report.problems).toEqual([]);
    expect(ok).toBe(true);
    expect(report.previousTag).toBeNull();
    expect(report.firstRelease).toBe(true);
    expect(report.firstCommits).toEqual([C1]);
    expect(report.commits.map((c: { commit: string }) => c.commit)).toEqual([C1, C2]);
    expect(report.firstApproved).toEqual({ commit: C1, pull: 40 });
    expect(report.toConfirm).toEqual({
      founderGithubAccountId: FOUNDER,
      scriptSha256: null,
      workflowSha256: null,
    });
    expect(report.hashes.founder).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses the placeholder at the release commit", async () => {
    const { ok, report } = await release(firstRepo(PLACEHOLDER_JSON), answersFor(), null);
    expect(ok).toBe(false);
    expect(report.problems[0]).toMatch(/placeholder/);
  });
});

describe("report mode (pull requests)", () => {
  const files = recorded("pull-files.json");
  const pull = { number: 41, head: { sha: HEAD_41 } };

  function reportAnswers(reviews: unknown[], changed = files): Answers {
    return {
      [`/repos/${REPO}/pulls/41/files`]: changed,
      [`/repos/${REPO}/pulls/41`]: pull,
      [`/repos/${REPO}/pulls/41/reviews`]: reviews,
    };
  }

  const repo = new FakeRepo([{ sha: C1, changes: "", files: { [FOUNDER_FILE]: FOUNDER_JSON } }], {
    "origin/main": C1,
  });

  it("reports the protected paths, including a renamed file's old path, and an approval present", async () => {
    const { api } = fakeApi(reportAnswers(recorded("pull-reviews.json")));
    const { ok, report } = await runReport({ repo: REPO, pr: "41" }, { git: repo.git, api });
    expect(ok).toBe(true);
    expect(report.missing).toBe(false);
    expect(report.protectedPaths).toEqual([
      "units/findings-report/wording/labels.ts",
      "units/findings-report/wording/oldLabels.ts",
    ]);
  });

  it('writes "founder approval missing" to the job summary and never blocks', async () => {
    const appended: string[] = [];
    const out = { log: jest.fn(), error: jest.fn() };
    const code = await main(["--mode", "report", "--repo", REPO, "--pr", "41"], {
      git: repo.git,
      api: fakeApi(reportAnswers([])).api,
      out,
      env: { GITHUB_STEP_SUMMARY: "/summary.md" },
      appendText: (_file: string, text: string) => void appended.push(text),
    });
    expect(code).toBe(0);
    expect(appended[0]).toMatch(new RegExp(`^${MISSING_APPROVAL}: `));
    expect(out.log).toHaveBeenCalledWith(MISSING_APPROVAL);
  });

  it("says no protected path changed when none did", async () => {
    const appended: string[] = [];
    const code = await main(["--mode", "report", "--repo", REPO, "--pr", "41"], {
      git: repo.git,
      api: fakeApi(reportAnswers([], [{ filename: "app/page.tsx" }])).api,
      out: { log: jest.fn(), error: jest.fn() },
      env: { GITHUB_STEP_SUMMARY: "/summary.md" },
      appendText: (_file: string, text: string) => void appended.push(text),
    });
    expect(code).toBe(0);
    expect(appended).toEqual(["no protected wording path changed\n"]);
  });

  it("reports the placeholder founder ID as a missing approval", async () => {
    const placeholder = new FakeRepo(
      [{ sha: C1, changes: "", files: { [FOUNDER_FILE]: PLACEHOLDER_JSON } }],
      { "origin/main": C1 },
    );
    const { api } = fakeApi(reportAnswers(recorded("pull-reviews.json")));
    const { report } = await runReport({ repo: REPO, pr: "41" }, { git: placeholder.git, api });
    expect(report.missing).toBe(true);
    expect(report.problems[0]).toMatch(/placeholder/);
  });
});

describe("arguments, pagination and the API client", () => {
  it("parses --name value pairs and refuses bad arguments", async () => {
    expect(parseArgs(["--mode", "release", "--previous-record", "r.json"])).toEqual({
      mode: "release",
      previousRecord: "r.json",
    });
    expect(() => parseArgs(["--mode"])).toThrow(/needs a value/);
    expect(() => parseArgs(["release"])).toThrow(/unexpected/);
    const out = { log: jest.fn(), error: jest.fn() };
    expect(await main(["--mode", "other", "--repo", REPO], { out, env: {} })).toBe(2);
    expect(await main(["--mode", "release"], { out, env: {} })).toBe(2);
    expect(await main(["--mode", "report", "--repo", REPO], { out, env: {} })).toBe(2);
    expect(await main(["oops"], { out, env: {} })).toBe(2);
  });

  it("reads every page of a list", async () => {
    const pages = [Array.from({ length: 100 }, (_, i) => i), [100, 101]];
    const api = jest.fn(async (p: string) => pages[Number(/[?&]page=(\d+)/.exec(p)![1]) - 1] ?? []);
    expect(await allPages(api, "/x")).toHaveLength(102);
    expect(api).toHaveBeenCalledTimes(2);
    await expect(allPages(async () => ({}), "/x")).rejects.toThrow(/unexpected answer/);
  });

  it("sends the token as a bearer header, never in the URL, and fails on an error status", async () => {
    const fetchImpl = jest.fn(async () => ({ ok: true, status: 200, json: async () => [1] }));
    const api = githubApi("synthetic-token", fetchImpl as never);
    expect(await api("/repos/a/b/pulls/1")).toEqual([1]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/a/b/pulls/1");
    expect(url).not.toContain("synthetic-token");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer synthetic-token");
    const failing = githubApi(undefined, (async () => ({ ok: false, status: 403 })) as never);
    await expect(failing("/repos/a/b?page=1")).rejects.toThrow(/answered 403/);
  });
});
