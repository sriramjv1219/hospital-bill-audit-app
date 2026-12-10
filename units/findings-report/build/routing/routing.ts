import "@/units/findings-report/boundary";
import type { Category } from "@/contracts/server/vocabulary/vocabulary";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import type { LetterType } from "@/contracts/types/shapes";
import type { Effort, FindingRoute } from "@/units/findings-report/model/stored";
import type { GroupedFinding } from "@/units/findings-report/build/types";
import {
  FAMILY_DOCUMENTS,
  MEDICAL_NECESSITY_CHECKS,
  PRICE_BREACH_CHECKS,
} from "@/units/findings-report/build/routing/checkTraits";

/*
 * Route, the Complex label, the settling document and effort (BR6.1 to BR6.5, BR9.2). The route
 * comes from the result; a hospital route becomes Complex on the rule data's sensitive list, a
 * medical-necessity check, or an amount at the threshold. A price finding stays with the billing
 * desk, because the sensitive list covers the choice of an implant, not its price.
 */

/** The route and the Complex label of a finding. */
export function routeOf(
  finding: GroupedFinding,
  category: Category,
  labelling: RuleSnapshot["labellingSettings"],
): { route: FindingRoute; complexLabel: boolean } {
  if (finding.kind === "guidance" || finding.whoToAsk === "explained") {
    return { route: "explained-no-billing-concern", complexLabel: false };
  }
  if (finding.settlingDocument && FAMILY_DOCUMENTS.includes(finding.settlingDocument)) {
    return { route: "you-can-sort-this-out", complexLabel: false };
  }
  if (finding.whoToAsk === "you-can-sort-this-out") {
    return { route: "you-can-sort-this-out", complexLabel: false };
  }
  const priceBreach = PRICE_BREACH_CHECKS.has(finding.checkId);
  const sensitive = labelling.complexCategories.includes(category) && !priceBreach;
  const necessity =
    MEDICAL_NECESSITY_CHECKS.has(finding.checkId) && labelling.medicalNecessityIsComplex;
  const threshold =
    labelling.complexValueThreshold !== undefined &&
    finding.affectedAmount >= labelling.complexValueThreshold;
  return sensitive || necessity || threshold
    ? { route: "complex-professional-advice", complexLabel: true }
    : { route: "ask-the-hospital", complexLabel: false };
}

/** The effort a check's follow-up takes, from its setting; medium when absent (BR9.2). */
export function effortOf(checkId: string, snapshot: RuleSnapshot): Effort {
  const setting = snapshot.checks.find((c) => c.checkId === checkId);
  const value = setting?.thresholds.effort;
  return value === "low" || value === "medium" || value === "high" ? value : "medium";
}

/** The letters a settling document needs (BR10.2). */
export function lettersForDocument(document: string | undefined): LetterType[] {
  if (document === "itemised-bill") return ["itemised-bill-request"];
  if (document === "implant-invoice" || document === "implant-invoice-or-sticker") {
    return ["implant-package-request"];
  }
  if (document === "package-letter" || document === "package-letter-or-estimate") {
    return ["implant-package-request"];
  }
  return [];
}
