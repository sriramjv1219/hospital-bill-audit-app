import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type {
  ClassifiedFinding,
  ClassifyInput,
  FindingClassifier,
} from "@/contracts/types/interfaces/units";
import { ok } from "@/contracts/server/errors/result";
import { candidateOf, group } from "@/units/findings-report/build/grouping/grouping";
import { routeOf } from "@/units/findings-report/build/routing/routing";
import {
  screenFinding,
  validateBuildInput,
} from "@/units/findings-report/build/screening/screening";
import { defaultCategoryOf } from "@/units/findings-report/build/screening/defaultCategories";
import type { Candidate } from "@/units/findings-report/build/types";

/*
 * The FindingClassifier (change note CN-22, CN-IF2) the accuracy runner scores: the same
 * candidate, grouping, money, class and route steps as the findings build, and the same
 * wording-free withholding checks (shared through build/screening, code review R-05), with no
 * wording, no session and no store. Only live outcomes with findings count, as in the build
 * (BR1.1). Checks that need the wording (a missing fact, a guard refusal) are the build's only.
 */

/** Classifies the findings of one set of outcomes. */
export async function classify(
  input: ClassifyInput,
): Promise<Result<{ findings: ClassifiedFinding[] }>> {
  const valid = validateBuildInput({
    run: { ruleLibraryVersion: input.snapshot.ruleLibraryVersion },
    outcomes: input.outcomes,
    snapshot: input.snapshot,
    details: input.billDetails,
  });
  if (!valid.ok) return valid;
  const index = valid.value;
  const candidates: Candidate[] = [];
  for (const outcome of input.outcomes) {
    if (outcome.stateAtRun === "shadow" || outcome.outcome !== "finding") continue;
    for (const result of outcome.results ?? [])
      candidates.push(candidateOf(outcome.checkId, result, index));
  }
  const findings: ClassifiedFinding[] = [];
  for (const f of group(candidates, index)) {
    // The same wording-free withholding checks as the build (review R-05): a finding the report
    // would withhold before its wording is not scored. A check is known when the rules table lists
    // it (Step 29): every profile has a row there, so the classifier never reads the wording.
    const screened = screenFinding(f, index, defaultCategoryOf(f.checkId) !== undefined);
    if ("refusal" in screened) continue;
    const { route } = routeOf(f, screened.category, input.snapshot.labellingSettings);
    findings.push({
      checkId: f.checkId,
      groupKey: f.groupKey,
      findingClass: f.findingClass,
      confidence: f.confidence,
      route,
      lineIds: [...f.lineIds],
      amount: f.affectedAmount,
      unallocatedDifference: f.unallocated,
    });
  }
  return ok({ findings });
}

/** The classifier as the contracts interface (CN-22). */
export const findingClassifier: FindingClassifier = { classify };
