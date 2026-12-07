/**
 * The reader trial (bill-analysis Bolt 3, OQ8; NFR Requirements R-11): runs each candidate reader
 * on the synthetic set and writes the reader-trial table: line accuracy, value accuracy, page time
 * per candidate, and whether each ran with no network and with models from local files (its
 * start-up self-check). Synthetic bills only; no real bill is ever used.
 *
 *   npx tsx scripts/reader-trial.ts --tesseract-image hbc-reader --paddle-image hbc-reader-paddle
 *   npx tsx scripts/reader-trial.ts --local     # tesseract.js as a plain process (no isolation)
 *
 * Output: reader-results/trial/reader-trial.json and reader-trial.md (a build artifact, never
 * committed). The PaddleOCR candidate reads images only, so it is given the photos and scans.
 *
 * Line accuracy matches lines one to one (`matchPage`, accuracy-runner TS-5), the rule the accuracy
 * runner scores with. The figures may go down against tables made before TS-5: a read line with
 * surplus cells no longer counts, and duplicate lines read once count once.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { accuracyOf } from "./lib/reader-accuracy";
import { dockerReaderCommand, runReaderProgram } from "./lib/reader-run";
import type { AnswerKey } from "./synthetic-bills/render";

const ROOT = path.resolve(__dirname, "..");
const FIXTURES = path.join(ROOT, "tests/fixtures/synthetic/bill-analysis");

interface Candidate {
  readonly name: string;
  readonly command: string[];
  readonly imagesOnly: boolean;
  readonly isolated: boolean;
  readonly env?: Record<string, string>;
}

export interface TrialRow {
  readonly candidate: string;
  readonly pages: number;
  readonly lineAccuracy: number;
  readonly valueAccuracy: number;
  readonly medianPageMs: number;
  readonly maxPageMs: number;
  readonly noNetwork: boolean;
  readonly modelsFromLocalFiles: boolean;
  readonly isolated: boolean;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const ratio = (c: number, t: number) => (t === 0 ? 0 : Math.round((c / t) * 10_000) / 10_000);

export async function trialPages(imagesOnly: boolean) {
  const manifest = JSON.parse(await readFile(path.join(FIXTURES, "manifest.json"), "utf8"))
    .pages as {
    id: string;
    file: string;
    format: string;
    pages: number;
  }[];
  const chosen = manifest.filter((p) => p.pages === 1 && (!imagesOnly || p.format === "photo"));
  return Promise.all(
    chosen.map(async (p) => ({
      id: p.id,
      bytes: new Uint8Array(await readFile(path.join(FIXTURES, p.file))),
      key: JSON.parse(
        await readFile(path.join(FIXTURES, "answer-keys", `${p.id}.json`), "utf8"),
      ) as AnswerKey,
    })),
  );
}

export async function runCandidate(candidate: Candidate): Promise<TrialRow> {
  const pages = (await trialPages(candidate.imagesOnly)).filter(
    (p) => p.key.expectedState === "read",
  );
  const run = await runReaderProgram(
    candidate.command,
    pages.map((p) => p.bytes),
    candidate.env,
  );
  let lines = [0, 0];
  let values = [0, 0];
  pages.forEach((page, i) => {
    const answer = run.pages[i]?.answer as
      { reading?: Parameters<typeof accuracyOf>[0] } | undefined;
    const acc = accuracyOf(answer?.reading, page.key);
    lines = [lines[0] + acc.lines.correct, lines[1] + acc.lines.total];
    values = [values[0] + acc.values.correct, values[1] + acc.values.total];
  });
  const times = run.pages.map((p) => p.ms).sort((a, b) => a - b);
  return {
    candidate: candidate.name,
    pages: pages.length,
    lineAccuracy: ratio(lines[0], lines[1]),
    valueAccuracy: ratio(values[0], values[1]),
    medianPageMs: times[Math.floor(times.length / 2)] ?? 0,
    maxPageMs: times.at(-1) ?? 0,
    noNetwork: run.hello.socketBlocked === true,
    modelsFromLocalFiles: run.hello.lockVerified === true,
    isolated: candidate.isolated,
  };
}

export function trialTable(rows: readonly TrialRow[]): string {
  const head =
    "| Candidate | Pages | Line accuracy | Value accuracy | Median page time | Slowest page | No network | Models from local files | Isolated container |\n|---|---|---|---|---|---|---|---|---|\n";
  const yes = (b: boolean) => (b ? "yes" : "no");
  return (
    head +
    rows
      .map(
        (r) =>
          `| ${r.candidate} | ${r.pages} | ${(r.lineAccuracy * 100).toFixed(1)}% | ${(r.valueAccuracy * 100).toFixed(1)}% | ${r.medianPageMs} ms | ${r.maxPageMs} ms | ${yes(r.noNetwork)} | ${yes(r.modelsFromLocalFiles)} | ${yes(r.isolated)} |`,
      )
      .join("\n") +
    "\n\nLine accuracy matches lines one to one (TS-5), so it may be lower than in tables made before TS-5: surplus cells and duplicates no longer count." +
    "\n\nSynthetic bills only; accuracy on real bills is measured separately on the offline machine after the residency decision.\n"
  );
}

async function main(): Promise<void> {
  const candidates: Candidate[] = [];
  if (process.argv.includes("--local")) {
    candidates.push({
      name: "tesseract-js (local process, not isolated)",
      command: [process.execPath, path.join(ROOT, "reader/src/main.ts")],
      imagesOnly: false,
      isolated: false,
      env: { READER_SOCKET_PROBE: "127.0.0.1:9" },
    });
  }
  const tesseract = arg("--tesseract-image");
  if (tesseract)
    candidates.push({
      name: "tesseract-js",
      command: dockerReaderCommand(tesseract),
      imagesOnly: false,
      isolated: true,
    });
  const paddle = arg("--paddle-image");
  if (paddle)
    candidates.push({
      name: "paddleocr",
      command: dockerReaderCommand(paddle),
      imagesOnly: true,
      isolated: true,
    });
  if (candidates.length === 0)
    throw new Error("name at least one candidate: --local, --tesseract-image or --paddle-image");
  const rows: TrialRow[] = [];
  for (const candidate of candidates) rows.push(await runCandidate(candidate));
  const out = path.resolve(ROOT, arg("--out") ?? "reader-results/trial");
  await mkdir(out, { recursive: true });
  await writeFile(
    path.join(out, "reader-trial.json"),
    `${JSON.stringify({ ranAt: new Date().toISOString(), rows }, null, 2)}\n`,
  );
  await writeFile(path.join(out, "reader-trial.md"), trialTable(rows));
  console.log(trialTable(rows));
}

if (process.argv[1] && /reader-trial\.ts$/.test(process.argv[1])) {
  main().catch((error: unknown) => {
    console.error("reader-trial: failed", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
