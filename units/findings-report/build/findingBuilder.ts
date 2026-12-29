import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { CheckId, CheckRunId, ReportId, SessionId } from "@/contracts/types/ids";
import type {
  CheckOutcome,
  ReportBillDetailsInput,
  RuleSnapshot,
  RunPurpose,
} from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { deriveFindingId } from "@/units/findings-report/ids/findingId";
import type { LineIndex } from "@/units/findings-report/build/lineIndex";
import { candidateOf, group } from "@/units/findings-report/build/grouping/grouping";
import { compareFindings, isFolded } from "@/units/findings-report/build/classing/classing";
import { PRICE_BREACH_CHECKS } from "@/units/findings-report/build/routing/checkTraits";
import {
  categoryOf,
  screenFinding,
  validateBuildInput,
} from "@/units/findings-report/build/screening/screening";
import {
  effortOf,
  lettersForDocument,
  routeOf,
} from "@/units/findings-report/build/routing/routing";
import { wordFinding } from "@/units/findings-report/build/wording/wordFinding";
import type { GroupedFinding } from "@/units/findings-report/build/types";
import type { CheckProfile } from "@/units/findings-report/model/catalogue";
import type {
  StoredEvidence,
  StoredFinding,
  WithheldFinding,
  WithheldReason,
  WithheldShare,
} from "@/units/findings-report/model/stored";
import { profileFor } from "@/units/findings-report/wording/profiles";

/*
 * The FindingBuilder (W1 steps 3 to 7; BR1 to BR4, BR6). It turns the live outcomes of one check
 * run into findings: one candidate per result, merged by group key, money placed on lines, class,
 * route, category, effort and folding set, worded from the check's profile through the guard, and
 * checked for its eight fields. A finding that fails any check is withheld with its money (R-25)
 * and logged with its check ID and field name only. It writes nothing; the publisher stores what
 * it returns. No clock, random value or service call shapes the result (BR1.7).
 */

/** What one build is given (C11 `buildFindings`, with the revision the publisher opened). */
export interface FindingBuildInput {
  readonly sessionId: SessionId;
  readonly reportId: ReportId;
  readonly revision: number;
  readonly run: {
    readonly checkRunId: CheckRunId;
    readonly purpose: RunPurpose;
    readonly ruleLibraryVersion: string;
  };
  readonly outcomes: readonly CheckOutcome[];
  readonly snapshot: RuleSnapshot;
  readonly details: ReportBillDetailsInput;
  /** The profile lookup; the catalogue's by default (tests inject a failing one). */
  readonly profiles?: (checkId: string) => CheckProfile | undefined;
}

/** What became of each outcome's check, for the checks part (BR8.7). */
export interface CheckStatus {
  readonly checkId: CheckId;
  readonly status: "performed" | "withheld" | "shadow" | "not-run";
  readonly reasonNotRun?: CheckOutcome["reasonNotRun"];
  readonly missingInput?: string;
  /**
   * A performed check that also has candidates waiting for the family's confirmation (CN-FU7): a
   * `finding` outcome carrying the note `awaiting-confirmation`.
   */
  readonly awaitingConfirmation?: true;
}

/** The note bill-analysis gives a finding outcome whose check also has candidates waiting. */
export const AWAITING_CONFIRMATION_NOTE = "awaiting-confirmation";

/** What the FindingBuilder returns. */
export interface BuiltFindings {
  readonly findings: StoredFinding[];
  readonly evidence: StoredEvidence[];
  readonly withheld: WithheldFinding[];
  readonly withheldShares: WithheldShare[];
  readonly checks: CheckStatus[];
  readonly index: LineIndex;
}

// The input check and the category moved to the shared screening module (code review R-05);
// they stay exported here for existing callers.
export { categoryOf, validateBuildInput };

/** A withheld finding's record and its shares (R-25). */
function withhold(
  f: GroupedFinding,
  reason: WithheldReason,
  fieldName: string,
): { record: WithheldFinding; shares: WithheldShare[] } {
  log("finding-withheld", { checkId: f.checkId, fieldName });
  const shares: WithheldShare[] = [];
  for (const id of f.lineIds) {
    const share = f.shares.get(id) ?? 0;
    if (share > 0) shares.push({ groupKey: f.groupKey, lineId: id, share });
  }
  return {
    record: {
      checkId: f.checkId,
      groupKey: f.groupKey,
      reason,
      fieldName,
      affectedAmount: f.affectedAmount,
      unallocatedDifference: f.unallocated,
      lineIds: [...f.lineIds],
    },
    shares,
  };
}

/** Builds the findings of one check run (W1 steps 3 to 7). */
export async function buildFindingsFrom(input: FindingBuildInput): Promise<Result<BuiltFindings>> {
  const valid = validateBuildInput(input);
  if (!valid.ok) return valid;
  const index = valid.value;
  const profiles = input.profiles ?? profileFor;
  const checks: CheckStatus[] = [];
  const candidates: ReturnType<typeof candidateOf>[] = [];
  for (const outcome of input.outcomes) {
    if (outcome.stateAtRun === "shadow") {
      checks.push({ checkId: outcome.checkId, status: "shadow" });
      continue;
    }
    if (outcome.outcome === "could-not-run") {
      checks.push({
        checkId: outcome.checkId,
        status: "not-run",
        ...(outcome.reasonNotRun ? { reasonNotRun: outcome.reasonNotRun } : {}),
        ...(outcome.missingInput ? { missingInput: outcome.missingInput } : {}),
      });
      continue;
    }
    checks.push({
      checkId: outcome.checkId,
      status: "performed",
      ...(outcome.outcome === "finding" && outcome.note === AWAITING_CONFIRMATION_NOTE
        ? { awaitingConfirmation: true as const }
        : {}),
    });
    if (outcome.outcome !== "finding") continue;
    for (const result of outcome.results ?? []) {
      candidates.push(candidateOf(outcome.checkId, result, index));
    }
  }

  const findings: StoredFinding[] = [];
  const withheld: WithheldFinding[] = [];
  const withheldShares: WithheldShare[] = [];
  const withheldChecks = new Set<string>();
  const groups = group(candidates, index);
  for (const f of groups) {
    const refuse = (reason: WithheldReason, fieldName: string) => {
      const w = withhold(f, reason, fieldName);
      withheld.push(w.record);
      withheldShares.push(...w.shares);
      withheldChecks.add(f.checkId);
    };
    // The wording-free withholding checks, shared with the FindingClassifier (review R-05).
    // The category comes from the rules table, not the profile (Step 29, founder decision 1).
    const found = profiles(f.checkId);
    const screened = screenFinding(f, index, found !== undefined);
    if ("refusal" in screened) {
      refuse(screened.refusal.reason, screened.refusal.fieldName);
      continue;
    }
    // screenFinding refuses a check with no profile ("missing-profile"), so one is known here.
    const profile: CheckProfile = found!;
    const { references, category } = screened;
    const { route, complexLabel } = routeOf(f, category, input.snapshot.labellingSettings);
    const words = wordFinding(f, profile, complexLabel, index);
    if ("fieldName" in words) {
      const reason = profile.factsUsed.includes(words.fieldName)
        ? "missing-fact"
        : "wording-failed";
      refuse(reason, words.fieldName === "explanation" ? "explanation" : words.fieldName);
      continue;
    }
    const findingId = await deriveFindingId(input.sessionId, f.groupKey);
    const letterKinds = [
      ...new Set([...profile.letterKinds, ...lettersForDocument(f.settlingDocument)]),
    ];
    const referenceDataVersion = f.references.find((r) => r.version !== "as-printed")?.version;
    findings.push({
      findingId,
      reportId: input.reportId,
      revision: input.revision,
      checkRunId: input.run.checkRunId,
      runPurpose: input.run.purpose,
      groupKey: f.groupKey,
      resultKeys: [...f.resultKeys],
      checkIds: [f.checkId],
      kind: f.kind,
      plainName: profile.plainName,
      category,
      findingClass: f.findingClass,
      confidence: f.confidence,
      affectedAmount: f.affectedAmount,
      unallocatedDifference: f.unallocated,
      documentRefs: [...f.documentRefs],
      references,
      route,
      complexLabel,
      folded: isFolded(f.confidence),
      priceBreach: PRICE_BREACH_CHECKS.has(f.checkId),
      ...(f.settlingDocument ? { settlingDocument: f.settlingDocument } : {}),
      effort: effortOf(f.checkId, input.snapshot),
      explanation: words.explanation,
      observation: words.observation,
      potentialConcern: words.potentialConcern,
      followUpActions: words.followUpActions,
      letterKinds,
      letterSentence: words.letterSentence,
      deskSentence: words.deskSentence,
      ruleLibraryVersion: input.snapshot.ruleLibraryVersion,
      ...(referenceDataVersion ? { referenceDataVersion } : {}),
    });
  }
  findings.sort(compareFindings);
  const evidence: StoredEvidence[] = [];
  const grouped = new Map(groups.map((g) => [g.groupKey, g]));
  for (const finding of findings) {
    const g = grouped.get(finding.groupKey)!;
    for (const lineId of g.lineIds) {
      evidence.push({ findingId: finding.findingId, lineId, share: g.shares.get(lineId) ?? 0 });
    }
  }
  const statuses = checks.map((c) =>
    c.status === "performed" && withheldChecks.has(c.checkId)
      ? { ...c, status: "withheld" as const }
      : c,
  );
  return ok({ findings, evidence, withheld, withheldShares, checks: statuses, index });
}
