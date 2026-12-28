#!/usr/bin/env node
// The failure step of the nightly job `session-privacy-endings-nightly` (code-generation Step 49;
// cicd-pipeline section 2, "Nightly real timings"; Infrastructure Design R-06). Run only inside
// GitHub Actions, in the job that alone holds `issues: write`, with the runner's `gh` and
// GITHUB_TOKEN: it opens one issue titled "session-privacy nightly real-timing run failed", or
// comments on it while it is still open, saying the release is blocked for session-privacy paths.
// The case-processing issue job is not reused, so the two units' failures never share an issue.
//   GH_TOKEN=... GH_REPO=... RUN_URL=... GITHUB_SHA=... node scripts/session-privacy/nightly-issue.mjs
// It prints the issue's action only; never the token.
import { execFileSync } from "node:child_process";
import path from "node:path";

/** The one issue's title (R-06). */
export const TITLE = "session-privacy nightly real-timing run failed";

/** The issue text for a failed run on `sha`. */
export function issueBody(sha, runUrl) {
  return (
    `The session-privacy nightly real-timing run (session-privacy-endings-nightly) failed on ${sha}: ${runUrl}. ` +
    "The release is blocked for session-privacy paths: scripts/session-privacy/release-gate.ts refuses a " +
    "release tag until a nightly run passes on a commit no older than the last change to session-privacy paths."
  );
}

/** Opens the issue, or comments on the open one with exactly this title. Answers what it did. */
export function reportFailure({ gh, sha, runUrl }) {
  const listed = JSON.parse(
    gh([
      "issue",
      "list",
      "--state",
      "open",
      "--search",
      `"${TITLE}" in:title`,
      "--json",
      "number,title",
    ]) || "[]",
  );
  const open = listed.find((issue) => issue.title === TITLE);
  const body = issueBody(sha, runUrl);
  if (open) {
    gh(["issue", "comment", String(open.number), "--body", body]);
    return `commented on issue #${open.number}`;
  }
  gh(["issue", "create", "--title", TITLE, "--body", body]);
  return "opened a new issue";
}

/** Runs `gh` with the runner's own token from the environment. */
function runGh(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

const isMain = process.argv[1] && path.basename(process.argv[1]) === "nightly-issue.mjs";
if (isMain) {
  const sha = process.env.GITHUB_SHA;
  const runUrl = process.env.RUN_URL;
  if (!sha || !runUrl) {
    console.error("nightly-issue: GITHUB_SHA and RUN_URL must be set");
    process.exit(2);
  }
  try {
    console.log(`nightly-issue: ${reportFailure({ gh: runGh, sha, runUrl })}`);
  } catch {
    console.error("nightly-issue: gh failed");
    process.exit(1);
  }
}
