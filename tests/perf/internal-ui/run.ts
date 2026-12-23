// The internal-ui speed job's runner (code-generation Step 50; cicd-pipeline section 2, "Speed
// job"). `tsx tests/perf/internal-ui/run.ts --short` on pull requests, `--full` nightly: it clears
// the raw samples, runs the `*.perf.ts` specs with Playwright against the skeleton server (synthetic
// data only), and writes `perf-results/internal-ui-perf.json` and the job summary. A missed target
// is marked, not failed (CI runners are not the final host); a spec that breaks fails the run.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  RAW_FILE,
  RESULT_FILE,
  parseSamples,
  resultFileOf,
  summaryOf,
  type PerfForm,
} from "./results";

function commitOf(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  const git = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  return git.status === 0 ? git.stdout.trim() : "unknown";
}

function main(argv: readonly string[]): number {
  const form: PerfForm = argv.includes("--full") ? "full" : "short";
  rmSync(RAW_FILE, { force: true });
  const run = spawnSync(
    "npx",
    ["playwright", "test", "-c", "playwright.internal-ui-perf.config.ts"],
    { stdio: "inherit", env: { ...process.env, INTERNAL_UI_PERF_FORM: form } },
  );
  const text = existsSync(RAW_FILE) ? readFileSync(RAW_FILE, "utf8") : "";
  const result = resultFileOf(parseSamples(text), {
    commit: commitOf(),
    form,
    measuredAt: new Date().toISOString(),
  });
  mkdirSync(path.dirname(RESULT_FILE), { recursive: true });
  writeFileSync(RESULT_FILE, `${JSON.stringify(result, null, 2)}\n`);
  const summary = summaryOf(result);
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  for (const f of result.figures.filter((x) => x.status === "miss")) {
    process.stdout.write(`::warning::${f.nfr} ${f.what}: ${f.p95} ${f.unit} over ${f.target}\n`);
  }
  return run.status === 0 ? 0 : 1;
}

process.exit(main(process.argv.slice(2)));
