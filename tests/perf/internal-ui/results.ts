// The internal-ui speed results (code-generation Step 50; performance-design section 9; cicd-pipeline
// section 2, "Speed job"). Pure: the perf specs append raw samples, and `run.ts` turns them into
// `internal-ui-perf.json` with each figure's 95th percentile, its target and pass or miss. A miss is
// marked, never failed: CI runners are not the final host. No Playwright import, so Jest tests it.
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/** Where the raw samples and the result file are written. */
export const RESULTS_DIR = path.join(process.cwd(), "perf-results");
export const RAW_FILE = path.join(RESULTS_DIR, "internal-ui-raw.ndjson");
export const RESULT_FILE = path.join(RESULTS_DIR, "internal-ui-perf.json");

/** The form: short on pull requests, full nightly. */
export type PerfForm = "short" | "full";

/** Runs per figure and the seeded sizes of each form (performance-design section 9). */
export const FORMS: Readonly<
  Record<PerfForm, { readonly runs: number; readonly bills: number; readonly items: number }>
> = Object.freeze({
  short: { runs: 3, bills: 100, items: 200 },
  full: { runs: 20, bills: 2000, items: 2000 },
});

/** The form named by `INTERNAL_UI_PERF_FORM` (short unless "full"). */
export function formOf(value: string | undefined): PerfForm {
  return value === "full" ? "full" : "short";
}

/** One figure's targets (NFR1.1 to NFR1.7). `max` is the most the 95th percentile may be. */
export interface FigureTarget {
  readonly id: string;
  readonly nfr: string;
  readonly what: string;
  readonly unit: "ms" | "count";
  readonly max: number;
}

/** The figures measured, with their targets. */
export const TARGETS: readonly FigureTarget[] = Object.freeze([
  { id: "page-frame", nfr: "NFR1.1", what: "page frame shown, every page", unit: "ms", max: 1000 },
  { id: "page-data", nfr: "NFR1.2", what: "page data shown, every page", unit: "ms", max: 2000 },
  {
    id: "csv-check",
    nfr: "NFR1.3",
    what: "2,000-row 4 MiB CSV checked in the browser",
    unit: "ms",
    max: 3000,
  },
  {
    id: "csv-longest-task",
    nfr: "NFR1.3",
    what: "longest task while the CSV is checked",
    unit: "ms",
    max: 200,
  },
  { id: "csv-refused", nfr: "NFR1.3", what: "a 2,001-row CSV refused", unit: "ms", max: 1000 },
  {
    id: "label-open",
    nfr: "NFR1.4",
    what: "60-page, 1,500-line label form drawn from its draft",
    unit: "ms",
    max: 2000,
  },
  {
    id: "label-keystroke",
    nfr: "NFR1.4",
    what: "interaction to next paint per keystroke",
    unit: "ms",
    max: 100,
  },
  {
    id: "poll-wrong-reads",
    nfr: "NFR1.6",
    what: "export state reads outside building and visible (fake clock)",
    unit: "count",
    max: 0,
  },
]);

/**
 * The figures this job cannot measure on the end-to-end server, with the reason. They are written
 * to the result file as "not-measured", which the release gate counts as a miss.
 */
export const NOT_MEASURED: Readonly<Record<string, string>> = Object.freeze({
  "draft-save":
    "NFR1.5: a draft is saved only for a consented bill, which needs a residency decision; the 2 MiB write is timed by test-set-quality-performance, and the once-a-minute and keepalive rules by Jest",
  "upload-25mb":
    "NFR1.7: page uploads answer REAL_BILLS_NOT_ALLOWED while no residency decision is in force; the chunking, resend and pacing are covered by Jest",
});

/** One raw sample line. */
export interface Sample {
  readonly id: string;
  readonly value: number;
  readonly label?: string;
}

/** Appends samples for the aggregation (one JSON line each). */
export function recordSamples(samples: readonly Sample[], file = RAW_FILE): void {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, samples.map((s) => `${JSON.stringify(s)}\n`).join(""));
}

/** The raw samples of a file's text; a broken line is skipped. */
export function parseSamples(text: string): Sample[] {
  return text.split("\n").flatMap((line) => {
    if (line.trim() === "") return [];
    try {
      const s = JSON.parse(line) as Sample;
      return typeof s.id === "string" && typeof s.value === "number" && Number.isFinite(s.value)
        ? [s]
        : [];
    } catch {
      return [];
    }
  });
}

/** The 95th percentile by the nearest-rank method. */
export function percentile95(values: readonly number[]): number {
  if (values.length === 0) throw new Error("no samples");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(0.95 * sorted.length);
  return sorted[Math.max(0, rank - 1)]!;
}

/** One figure in the result file. */
export interface FigureResult {
  readonly id: string;
  readonly nfr: string;
  readonly what: string;
  readonly unit: string;
  readonly target: number;
  readonly status: "pass" | "miss" | "not-measured";
  readonly p95?: number;
  readonly samples: number;
  readonly worst?: string;
  readonly reason?: string;
}

/** The result file (`internal-ui-perf.json`). */
export interface ResultFile {
  readonly schemaVersion: 1;
  readonly commit: string;
  readonly form: PerfForm;
  readonly measuredAt: string;
  readonly figures: readonly FigureResult[];
  readonly misses: number;
}

/** The result file from the samples: each target's 95th percentile, pass or miss. */
export function resultFileOf(
  samples: readonly Sample[],
  meta: { readonly commit: string; readonly form: PerfForm; readonly measuredAt: string },
): ResultFile {
  const figures: FigureResult[] = TARGETS.map((target) => {
    const mine = samples.filter((s) => s.id === target.id);
    if (mine.length === 0) {
      return {
        id: target.id,
        nfr: target.nfr,
        what: target.what,
        unit: target.unit,
        target: target.max,
        status: "not-measured" as const,
        samples: 0,
        reason: "no sample was recorded (the spec failed or was skipped)",
      };
    }
    const p95 = percentile95(mine.map((s) => s.value));
    const worst = [...mine].sort((a, b) => b.value - a.value)[0]!;
    return {
      id: target.id,
      nfr: target.nfr,
      what: target.what,
      unit: target.unit,
      target: target.max,
      status: p95 <= target.max ? ("pass" as const) : ("miss" as const),
      p95: Math.round(p95 * 10) / 10,
      samples: mine.length,
      ...(worst.label ? { worst: `${worst.label} (${Math.round(worst.value)})` } : {}),
    };
  });
  for (const [id, reason] of Object.entries(NOT_MEASURED)) {
    figures.push({
      id,
      nfr: reason.slice(0, reason.indexOf(":")),
      what: id,
      unit: "ms",
      target: 2000,
      status: "not-measured",
      samples: 0,
      reason,
    });
  }
  return {
    schemaVersion: 1,
    commit: meta.commit,
    form: meta.form,
    measuredAt: meta.measuredAt,
    figures,
    misses: figures.filter((f) => f.status !== "pass").length,
  };
}

/** The job summary lines: one Markdown table row per figure, misses marked. */
export function summaryOf(result: ResultFile): string {
  const rows = result.figures.map((f) => {
    const mark = f.status === "pass" ? "pass" : f.status === "miss" ? "**MISS**" : "not measured";
    const value = f.p95 !== undefined ? `${f.p95} ${f.unit}` : "-";
    return `| ${f.nfr} | ${f.what} | ${value} | ${f.target} ${f.unit} | ${mark} |`;
  });
  return [
    `### internal-ui performance (${result.form} form, ${result.commit.slice(0, 12)})`,
    "",
    "| NFR | Figure | 95th percentile | Target | Result |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    `${result.misses} figure(s) missed or not measured. A miss is marked, not failed (CI runners are not the final host).`,
    "",
  ].join("\n");
}
