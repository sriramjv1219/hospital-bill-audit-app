import "server-only";
import { z } from "zod";
import type { AccuracyCheckClasses } from "@/contracts/types/interfaces/units";
import type { AccuracyRunResult } from "@/contracts/types/shapes";
import type { CheckId } from "@/contracts/types/ids";
import { log } from "@/contracts/server/log/logger";

/*
 * The launcher's screen summary (plan Step 11; monitoring-design "Dashboards"; NFR8.1). It prints,
 * through the allow-list logger only: the counts by reason, the reading figures and per-feature
 * figures (with "not measured" where nothing is behind them, section 4.3), each check's precision
 * (with "not measured" for a check with no labelled issue), the checks below their class target as
 * "stays in shadow" (AC9.4.4; the runner never changes a check's state, U10 decides), with the
 * class from bill-analysis's `checkClasses` (Q8 B) and "no class" for a check that has none, the result
 * file's path and its fingerprint. Nothing from a bill can reach it: every line is a code, a label,
 * a number or a checked path.
 */

/** The class targets of AC9.4.4: 90% for "Likely error", 75% for "Worth asking" (NFR4). */
export const CLASS_TARGETS = { "likely-error": 0.9, "worth-asking": 0.75 } as const;
/** A check class with a target: "Likely error" or "Worth asking" (AC9.4.4). */
export type CheckClass = keyof typeof CLASS_TARGETS;

/** The class map the summary judges by, from bill-analysis's `checkClasses` (Q8 B). */
export function classMapOf(classes: AccuracyCheckClasses): Map<string, CheckClass> {
  const map = new Map<string, CheckClass>();
  for (const c of classes) if (c.checkClass !== "no-class") map.set(c.checkId, c.checkClass);
  return map;
}

const Figure = z.object({ fraction: z.number(), measured: z.boolean() });

/** The part of the run log the summary reads; the runner wrote and checked the whole of it. */
export const SummaryRunLog = z.object({
  runId: z.string(),
  counts: z.object({
    listed: z.number(),
    scored: z.number(),
    refused: z.number(),
    failed: z.number(),
  }),
  reasons: z.record(z.string(), z.number()),
  notMeasured: z.array(z.string()),
  features: z.record(z.string(), Figure),
  fingerprint: z.string().optional(),
});
/** The run-log fields the summary reads (security-design.md section 4.3). */
export type SummaryRunLog = z.output<typeof SummaryRunLog>;

/** The summary's inputs: the run log, the result file, the class map (Q8 B) and the result file's path (AC9.4.4). */
export interface SummaryInput {
  readonly runLog: SummaryRunLog;
  readonly result: AccuracyRunResult;
  /** Each check's class, from bill-analysis's `checkClasses`; a check with none is "no class". */
  readonly classes: ReadonlyMap<string, CheckClass>;
  readonly resultPath: string;
}

/** The printed summary: what was not measured, which checks stay in shadow, and the lines to print (AC9.4.4; NFR8.1). */
export interface Summary {
  readonly notMeasured: readonly string[];
  readonly staysInShadow: readonly string[];
  readonly checksNotMeasured: readonly string[];
  readonly noClass: readonly string[];
}

const asCheckId = (id: string) => id as CheckId;

/** The checks below their class target, sorted (AC9.4.4); a check not measured is not judged. */
export function checksBelowTarget(
  perCheck: AccuracyRunResult["perCheck"],
  classes: ReadonlyMap<string, CheckClass>,
): string[] {
  return perCheck
    .filter((c) => {
      const cls = classes.get(c.checkId);
      return cls !== undefined && c.billsWithError > 0 && c.precision < CLASS_TARGETS[cls];
    })
    .map((c) => c.checkId)
    .sort();
}

/** Prints the summary and returns what it listed. */
export function printSummary(input: SummaryInput): Summary {
  const { runLog, result } = input;
  for (const [reasonCode, count] of Object.entries(runLog.reasons).sort()) {
    log("accuracy.summary.count", { reasonCode, count });
  }
  const notMeasured = new Set(runLog.notMeasured);
  const figure = (name: string, fraction: number, measured: boolean) =>
    log(
      "accuracy.summary.figure",
      measured ? { figure: name, fraction } : { figure: name, reasonCode: "not-measured" },
    );
  figure("lineAccuracyPdf", result.lineAccuracyPdf, !notMeasured.has("lineAccuracyPdf"));
  figure("lineAccuracyPhoto", result.lineAccuracyPhoto, !notMeasured.has("lineAccuracyPhoto"));
  for (const [name, f] of Object.entries(runLog.features).sort()) {
    figure(`feature.${name}`, f.fraction, f.measured);
  }
  const checksNotMeasured: string[] = [];
  for (const check of result.perCheck) {
    if (check.billsWithError === 0) {
      checksNotMeasured.push(check.checkId);
      log("accuracy.summary.check", { checkId: check.checkId, reasonCode: "not-measured" });
    } else {
      log("accuracy.summary.check", {
        checkId: check.checkId,
        fraction: check.precision,
        count: check.billsWithError,
      });
    }
  }
  const staysInShadow = checksBelowTarget(result.perCheck, input.classes);
  for (const checkId of staysInShadow) {
    log("accuracy.summary.check", { checkId: asCheckId(checkId), reasonCode: "stays-in-shadow" });
  }
  const noClass = result.perCheck
    .map((c) => c.checkId as string)
    .filter((id) => !input.classes.has(id))
    .sort();
  for (const checkId of noClass) {
    log("accuracy.summary.check", { checkId: asCheckId(checkId), reasonCode: "no-class" });
  }
  log("accuracy.summary.result", {
    runId: runLog.runId,
    count: runLog.counts.scored,
    filePath: input.resultPath,
    ...(runLog.fingerprint ? { sha256: runLog.fingerprint } : {}),
  });
  return {
    notMeasured: [
      ...runLog.notMeasured.filter((n) => !n.startsWith("feature:")),
      ...Object.entries(runLog.features)
        .filter(([, f]) => !f.measured)
        .map(([name]) => `feature.${name}`)
        .sort(),
    ],
    staysInShadow,
    checksNotMeasured,
    noClass,
  };
}
