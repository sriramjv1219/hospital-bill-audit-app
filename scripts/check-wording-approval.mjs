#!/usr/bin/env node
// The founder wording approval check (findings-report cicd-pipeline section 2; NFR17.2; R-01, R-02,
// R-15, R-18). Self-contained: it imports only Node built-ins, so nothing outside the protected
// paths can change its result. It never prints the GitHub token.
//
// Usage:
//   node scripts/check-wording-approval.mjs --mode release --repo <owner/name>
//        [--release-commit <sha>] [--previous-record <path>] [--tag-pattern <glob>] [--base main]
//   node scripts/check-wording-approval.mjs --mode report --repo <owner/name> --pr <number>
//        [--founder-ref origin/main]
//
// Release mode blocks: every commit since the last release tag that touches a protected path must
// come from a merged pull request into `main` whose merge commit it is, with the founder's latest
// review APPROVED on the pull request's head commit. Report mode (pull requests) only reports, and
// writes "founder approval missing" to the job summary.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";

/** The protected paths (section 2): a path ending in "/" covers its whole folder. */
export const PROTECTED_PATHS = [
  "units/findings-report/wording/",
  "units/findings-report/wording/founder.json",
  "scripts/check-wording-approval.mjs",
  ".github/workflows/release.yml",
  ".github/CODEOWNERS",
];
export const FOUNDER_FILE = "units/findings-report/wording/founder.json";
export const SCRIPT_FILE = "scripts/check-wording-approval.mjs";
export const WORKFLOW_FILE = ".github/workflows/release.yml";
export const MISSING_APPROVAL = "founder approval missing";

const API = "https://api.github.com";
const PAGE = 100;

/** Whether a repository path is protected. */
export function isProtected(file) {
  return PROTECTED_PATHS.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p));
}

/**
 * Parses `git diff --name-status -M` output into changes. A rename or copy lists both its old and
 * its new path, so a rename out of the protected folder still counts.
 */
export function parseNameStatus(text) {
  return text
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => {
      const [status, ...paths] = row.split("\t");
      return { status: status.charAt(0), paths };
    });
}

/** The protected paths a list of changes touches, old and new. */
export function protectedPathsIn(changes) {
  return [...new Set(changes.flatMap((c) => c.paths).filter(isProtected))].sort();
}

/** The default git runner: `git <args>` in the working directory, as text. */
export function defaultGit(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const lines = (text) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** The changes a commit makes against its first parent (or against nothing, for a root commit). */
export function changesOf(git, commit) {
  const parents = lines(git(["rev-list", "--parents", "-n", "1", commit]))[0]
    .split(" ")
    .slice(1);
  const text =
    parents.length === 0
      ? git(["diff-tree", "--root", "--no-commit-id", "-r", "--name-status", "-M", commit])
      : git(["diff", "--name-status", "-M", `${commit}^1`, commit]);
  return parseNameStatus(text);
}

/** The newest release tag reachable from the release commit's parent, or null if there is none. */
export function lastReleaseTag(git, releaseCommit, pattern) {
  const parents = lines(git(["rev-list", "--parents", "-n", "1", releaseCommit]))[0]
    .split(" ")
    .slice(1);
  if (parents.length === 0) return null;
  const tags = lines(
    git(["tag", "--list", pattern, "--merged", `${releaseCommit}^1`, "--sort=-creatordate"]),
  );
  return tags[0] ?? null;
}

/** The commits to check, oldest first: after the last tag, or every commit from the first (R-18). */
export function commitRange(git, releaseCommit, previousTag) {
  return previousTag
    ? lines(git(["rev-list", "--reverse", `${previousTag}..${releaseCommit}`]))
    : lines(git(["rev-list", "--reverse", releaseCommit]));
}

/** A file's text at a ref, or null when it does not exist there. */
export function fileAt(git, ref, file) {
  try {
    return git(["show", `${ref}:${file}`]);
  } catch {
    return null;
  }
}

const sha256 = (text) => (text === null ? null : createHash("sha256").update(text).digest("hex"));

/**
 * The founder's numeric GitHub account ID from the text of `founder.json`. The placeholder (`0`,
 * or a file still carrying its `placeholder` note) and any non-positive or non-integer ID are
 * refused (plan Q6).
 */
export function readFounderId(text) {
  if (text === null) return { ok: false, reason: "founder.json is missing" };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "founder.json is not valid JSON" };
  }
  const id = parsed?.githubAccountId;
  if (parsed?.placeholder !== undefined || id === 0)
    return { ok: false, reason: "founder.json still holds the placeholder ID" };
  if (!Number.isSafeInteger(id) || id <= 0)
    return { ok: false, reason: "founder.json does not hold a positive numeric account ID" };
  return { ok: true, id };
}

/** The founder's latest deciding review (APPROVED, CHANGES_REQUESTED or DISMISSED), or null. */
export function latestFounderReview(reviews, founderId) {
  const deciding = reviews
    .map((review, index) => ({ review, index }))
    .filter(
      ({ review }) =>
        review.user?.id === founderId &&
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state),
    )
    .sort(
      (a, b) =>
        String(a.review.submitted_at ?? "").localeCompare(String(b.review.submitted_at ?? "")) ||
        a.index - b.index,
    );
  return deciding.at(-1)?.review ?? null;
}

/** Why the founder's reviews do not approve this head commit, or null when they do (rules 5, 6). */
export function approvalProblem(reviews, founderId, headSha) {
  const latest = latestFounderReview(reviews, founderId);
  if (!latest) return "the founder has not approved it";
  if (latest.state === "DISMISSED") return "the founder's approval was dismissed";
  if (latest.state !== "APPROVED") return "the founder's latest review requests changes";
  if (latest.commit_id !== headSha)
    return "the founder's approval is on an earlier commit, not the head at merge";
  return null;
}

/** Why a pull request does not carry commit C to `base`, or null when it does (rules 2 to 4). */
export function pullProblem(pull, commit, base) {
  if (pull.state !== "closed" || !pull.merged_at)
    return `pull request #${pull.number} is not merged`;
  if (pull.base?.ref !== base)
    return `pull request #${pull.number} was merged into ${pull.base?.ref}, not ${base}`;
  if (pull.merge_commit_sha !== commit)
    return `pull request #${pull.number}'s merge commit is not ${commit}`;
  return null;
}

/** Applies the rule (R-02) to one protected commit. */
export async function checkCommit(api, repo, commit, founderId, base = "main") {
  const pulls = await api(`/repos/${repo}/commits/${commit}/pulls`);
  if (!Array.isArray(pulls) || pulls.length === 0)
    return { commit, ok: false, problems: ["no pull request lists it (a direct push)"] };
  const problems = [];
  for (const pull of pulls) {
    const merged = pullProblem(pull, commit, base);
    if (merged) {
      problems.push(merged);
      continue;
    }
    const reviews = await allPages(api, `/repos/${repo}/pulls/${pull.number}/reviews`);
    const approval = approvalProblem(reviews, founderId, pull.head?.sha);
    if (!approval) return { commit, ok: true, pull: pull.number, problems: [] };
    problems.push(`pull request #${pull.number}: ${approval}`);
  }
  return { commit, ok: false, problems };
}

/** Every page of a list endpoint. */
export async function allPages(api, path) {
  const out = [];
  for (let page = 1; ; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const items = await api(`${path}${sep}per_page=${PAGE}&page=${page}`);
    if (!Array.isArray(items)) throw new Error(`unexpected answer from ${path}`);
    out.push(...items);
    if (items.length < PAGE) return out;
  }
}

/** The default GitHub API client, with the workflow token from GITHUB_TOKEN. */
export function githubApi(token = process.env.GITHUB_TOKEN, fetchImpl = globalThis.fetch) {
  return async (path) => {
    const response = await fetchImpl(`${API}${path}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response.ok)
      throw new Error(`GitHub API ${path.split("?")[0]} answered ${response.status}`);
    return response.json();
  };
}

/** The previous release record (R-15): its three hashes and the founder ID. */
export function readPreviousRecord(file, readText = (f) => readFileSync(f, "utf8")) {
  if (!file) return { ok: false, reason: "no --previous-record was given" };
  let record;
  try {
    record = JSON.parse(readText(file));
  } catch {
    return { ok: false, reason: `the previous release record ${file} is missing or unreadable` };
  }
  const hashes = record?.wordingApproval?.hashes;
  const id = record?.wordingApproval?.founderGithubAccountId;
  const hex = /^[0-9a-f]{64}$/;
  if (!hashes || !["workflow", "script", "founder"].every((k) => hex.test(hashes[k] ?? "")))
    return { ok: false, reason: "the previous release record lacks its three hashes" };
  if (!Number.isSafeInteger(id) || id <= 0)
    return { ok: false, reason: "the previous release record lacks the founder ID" };
  return { ok: true, hashes, founderId: id };
}

/** The three hashes of the gate's own files at a ref (R-01). */
export function gateHashes(git, ref) {
  return {
    workflow: sha256(fileAt(git, ref, WORKFLOW_FILE)),
    script: sha256(fileAt(git, ref, SCRIPT_FILE)),
    founder: sha256(fileAt(git, ref, FOUNDER_FILE)),
  };
}

/**
 * Release mode (blocking). Returns `{ ok, report }`; `report` is what is printed.
 * @returns {Promise<{ ok: boolean, report: Record<string, any> }>}
 */
export async function runRelease(options, deps) {
  const { git, api } = deps;
  const base = options.base ?? "main";
  const release = lines(git(["rev-parse", options.releaseCommit ?? "HEAD"]))[0];
  const previousTag = lastReleaseTag(git, release, options.tagPattern ?? "v*");
  /** @type {Record<string, any>} */
  const report = { mode: "release", releaseCommit: release, previousTag, problems: [] };

  let founder;
  if (previousTag) {
    // R-15: fail closed without the previous record and its baseline.
    const record = readPreviousRecord(options.previousRecord, deps.readText);
    if (!record.ok) return { ok: false, report: { ...report, problems: [record.reason] } };
    founder = readFounderId(fileAt(git, previousTag, FOUNDER_FILE));
    if (!founder.ok)
      return {
        ok: false,
        report: { ...report, problems: [`no baseline at ${previousTag}: ${founder.reason}`] },
      };
    if (founder.id !== record.founderId)
      return {
        ok: false,
        report: {
          ...report,
          problems: [`founder.json at ${previousTag} does not match the previous release record`],
        },
      };
    report.previousHashes = record.hashes;
  } else {
    // R-18: the first release reads the ID at the release commit and checks every commit.
    founder = readFounderId(fileAt(git, release, FOUNDER_FILE));
    report.firstRelease = true;
    report.firstCommits = lines(git(["rev-list", "--max-parents=0", release]));
    if (!founder.ok) return { ok: false, report: { ...report, problems: [founder.reason] } };
  }
  report.founderGithubAccountId = founder.id;

  const checked = [];
  for (const commit of commitRange(git, release, previousTag)) {
    const changes = changesOf(git, commit);
    const paths = protectedPathsIn(changes);
    if (paths.length === 0) continue;
    const result = await checkCommit(api, options.repo, commit, founder.id, base);
    const addsFounder = changes.some((c) => c.status === "A" && c.paths.includes(FOUNDER_FILE));
    checked.push({ ...result, paths, addsFounder });
  }
  report.commits = checked;
  report.problems = checked
    .filter((c) => !c.ok)
    .flatMap((c) => c.problems.map((p) => `${c.commit}: ${p}`));

  report.hashes = gateHashes(git, release);
  if (report.previousHashes)
    report.changedSincePrevious = Object.fromEntries(
      Object.entries(report.hashes).map(([k, v]) => [k, v !== report.previousHashes[k]]),
    );
  if (report.firstRelease) {
    const creator = checked.find((c) => c.addsFounder);
    report.firstApproved = creator
      ? { commit: creator.commit, pull: creator.pull ?? null }
      : { commit: null, pull: null };
    report.toConfirm = {
      founderGithubAccountId: founder.id,
      scriptSha256: report.hashes.script,
      workflowSha256: report.hashes.workflow,
    };
    if (!creator) report.problems.push("no commit in the range adds founder.json");
  }
  return { ok: report.problems.length === 0, report };
}

/**
 * Report mode (pull requests): never blocks; says whether the founder's approval is missing.
 * @returns {Promise<{ ok: boolean, report: Record<string, any> }>}
 */
export async function runReport(options, deps) {
  const { git, api } = deps;
  /** @type {Record<string, any>} */
  const report = { mode: "report", pull: options.pr, missing: false, problems: [] };
  const files = await allPages(api, `/repos/${options.repo}/pulls/${options.pr}/files`);
  const paths = [
    ...new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean))),
  ].filter(isProtected);
  report.protectedPaths = paths.sort();
  if (paths.length === 0) return { ok: true, report };

  const founder = readFounderId(fileAt(git, options.founderRef ?? "origin/main", FOUNDER_FILE));
  const pull = await api(`/repos/${options.repo}/pulls/${options.pr}`);
  if (!founder.ok) report.problems.push(founder.reason);
  else {
    const reviews = await allPages(api, `/repos/${options.repo}/pulls/${options.pr}/reviews`);
    const problem = approvalProblem(reviews, founder.id, pull.head?.sha);
    if (problem) report.problems.push(problem);
  }
  report.missing = report.problems.length > 0;
  return { ok: true, report };
}

/** Parses `--name value` pairs. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (!name.startsWith("--")) throw new Error(`unexpected argument ${name}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
    out[name.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    i += 1;
  }
  return out;
}

/** Runs the check; returns the exit code. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? console;
  const env = deps.env ?? process.env;
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    out.error(error.message);
    return 2;
  }
  options.repo ??= env.GITHUB_REPOSITORY;
  if (!options.repo || !["release", "report"].includes(options.mode)) {
    out.error("usage: --mode release|report --repo <owner/name> (see the file header)");
    return 2;
  }
  const run = {
    git: deps.git ?? defaultGit,
    api: deps.api ?? githubApi(env.GITHUB_TOKEN),
    readText: deps.readText,
  };
  try {
    if (options.mode === "report") {
      if (!options.pr) {
        out.error("--pr is needed in report mode");
        return 2;
      }
      const { report } = await runReport(options, run);
      out.log(JSON.stringify(report, null, 2));
      const summary = env.GITHUB_STEP_SUMMARY;
      const text = report.missing
        ? `${MISSING_APPROVAL}: ${report.problems.join("; ")}\n`
        : report.protectedPaths.length > 0
          ? "founder approval present\n"
          : "no protected wording path changed\n";
      if (summary) (deps.appendText ?? appendFileSync)(summary, text);
      if (report.missing) out.log(MISSING_APPROVAL);
      return 0;
    }
    const { ok, report } = await runRelease(options, run);
    out.log(JSON.stringify(report, null, 2));
    if (!ok) for (const problem of report.problems) out.error(problem);
    return ok ? 0 : 1;
  } catch (error) {
    // Fail closed: any git or API failure blocks a release.
    const message = `wording approval check failed: ${error instanceof Error ? error.message : error}`;
    out.error(message);
    if (options.mode !== "report") return 1;
    if (env.GITHUB_STEP_SUMMARY)
      (deps.appendText ?? appendFileSync)(
        env.GITHUB_STEP_SUMMARY,
        `${MISSING_APPROVAL}: ${message}\n`,
      );
    return 0;
  }
}

if (process.argv[1] && /check-wording-approval\.mjs$/.test(process.argv[1]))
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
