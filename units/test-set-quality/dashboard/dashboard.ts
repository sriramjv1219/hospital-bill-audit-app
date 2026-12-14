import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type {
  DashboardCheck,
  DashboardRatings,
  TestSetDashboard,
} from "@/contracts/types/interfaces/units";
import type { GroupedRatings } from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { DashboardInput } from "@/contracts/server/schemas/operations";
import { runFacts, runSummaryOf } from "@/units/test-set-quality/import/importRun";
import {
  PRECISION_TARGETS,
  READING_TARGETS,
  TREND_RUNS,
  figureOf,
  missedIssueRateOf,
  withdrawnSinceOf,
  type AccuracyRunRecord,
} from "@/units/test-set-quality/model/runs";
import { classOf, viewOf } from "@/units/test-set-quality/promotion/promote";
import {
  authorize,
  LABELLERS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * The dashboard (functional-spec W10; BR9.1 to BR9.5; AC10.3.1, AC10.3.2, AC9.4.1, AC9.4.3,
 * AC9.4.4, AC9.4.7; code-generation Step 49). It answers the newest run's reading accuracy per
 * format and precision per check, each with the run before and up to 10 runs of trend; the overall
 * missed-issue rate weighted by bills with the error; the 95% and 90% reading flags and each check's
 * precision flag; the runs with their withdrawn bills; pending promotions; and the ratings from
 * feedback-insights as answered, or "ratings unavailable" when they fail or take over 15 s. A flag
 * switches nothing: a flagged check simply cannot pass the gate (BR9.4). With no run it answers
 * no-run-yet, never zeros (BR9.2). Nothing here is cached: every open reads the store afresh.
 */

/** What the dashboard needs. */
export interface DashboardDeps extends OperationDeps {
  readonly store: TestSetStore;
  /** feedback-insights' `groupedRatings` (C12), bound by the container; absent means unavailable. */
  readonly ratings?: () => Promise<Result<GroupedRatings>>;
  /** The longest wait for the ratings (reliability-design section 1): 15 s; tests pass less. */
  readonly ratingsTimeoutMs?: number;
}

/** The longest wait for `groupedRatings` (reliability-design section 1). */
export const RATINGS_TIMEOUT_MS = 15_000;

/** The ratings as answered, or unavailable on a failure, a throw or a wait over the limit (BR9.5). */
export async function ratingsOf(deps: DashboardDeps): Promise<DashboardRatings> {
  if (!deps.ratings) return { state: "unavailable" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deps.ratingsTimeoutMs ?? RATINGS_TIMEOUT_MS);
  });
  try {
    const answer = await Promise.race([deps.ratings(), timeout]);
    return answer !== "timeout" && answer.ok
      ? { state: "available", ratings: answer.value }
      : { state: "unavailable" };
  } catch {
    return { state: "unavailable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The per-check figures of the newest run (BR9.1, BR9.4), in check ID order. */
export function checksOf(runs: readonly AccuracyRunRecord[]): DashboardCheck[] {
  const latest = runs[0];
  if (!latest) return [];
  return [...latest.perCheck]
    .sort((a, b) => (a.checkId < b.checkId ? -1 : 1))
    .flatMap((c) => {
      const checkClass = classOf(c.checkId) ?? "no-class";
      const figure = figureOf(
        runs,
        (r) => r.perCheck.find((x) => x.checkId === c.checkId)?.precision,
        PRECISION_TARGETS[checkClass],
      );
      return figure
        ? [
            {
              ...figure,
              checkId: c.checkId,
              checkClass,
              billsWithError: c.billsWithError,
              billsWithout: c.billsWithout,
              missedIssueRate: c.missedIssueRate,
            },
          ]
        : [];
    });
}

/** W10: the dashboard (BR9.1 to BR9.5). */
export function dashboard(deps: DashboardDeps, raw: unknown): Promise<Result<TestSetDashboard>> {
  return runOperation(deps, "dashboard", async (): Promise<Result<TestSetDashboard>> => {
    const input = parse(DashboardInput, raw);
    if (!input.ok) return input;
    const allowed = await authorize(deps, {
      staffId: input.value.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "accuracy-run",
    });
    if (!allowed.ok) return allowed;
    // The ratings call runs beside the store read; neither waits for the other.
    const [read, ratings] = await Promise.all([
      deps.store.transaction("app", async (tx) => {
        const runs = await tx.runs();
        const facts = await runFacts(tx, runs.slice(0, TREND_RUNS));
        const pending = (await tx.promotions()).filter((p) => p.status === "pending");
        return ok({ runs, facts, pending });
      }),
      ratingsOf(deps),
    ]);
    if (!read.ok) return read;
    const { runs, facts } = read.value;
    const byId = new Map(runs.map((r) => [r.accuracyRunId as string, r]));
    const pendingPromotions = read.value.pending.map((p) => {
      const run = byId.get(p.accuracyRunId);
      return viewOf(p, run ? withdrawnSinceOf(run, facts.withdrawn) : 0);
    });
    if (runs.length === 0) return ok({ state: "no-run-yet", ratings, pendingPromotions });
    const recent = runs.slice(0, TREND_RUNS);
    const latest = recent[0];
    const missed = missedIssueRateOf(latest);
    return ok({
      state: "runs",
      latestRun: runSummaryOf(latest, facts.sources, facts.withdrawn),
      readingPdf: figureOf(recent, (r) => r.lineAccuracyPdf, READING_TARGETS.pdf)!,
      readingPhoto: figureOf(recent, (r) => r.lineAccuracyPhoto, READING_TARGETS.photo)!,
      ...(missed !== undefined ? { missedIssueRate: missed } : {}),
      checks: checksOf(recent),
      coverage: latest.coverage,
      runs: recent.map((r) => runSummaryOf(r, facts.sources, facts.withdrawn)),
      pendingPromotions,
      ratings,
    });
  });
}
