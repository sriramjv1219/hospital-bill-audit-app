import "@/units/findings-report/boundary";
import type { LetterType } from "@/contracts/types/shapes";
import { LETTER_TYPES } from "@/contracts/server/schemas/reportContent";
import { byText } from "@/units/findings-report/build/classing/classing";
import type { StoredFinding, StoredMark } from "@/units/findings-report/model/stored";

/*
 * The Top 3 ranking, the actionable set and the letter choice (BR9.1, BR9.2, BR10.2, BR10.3).
 * Scores compare as cross-multiplied whole numbers, so no rounding can change an order.
 */

/** The family's marks by finding ID. */
export type Marks = Readonly<Record<string, StoredMark | undefined>>;

const LIKELIHOOD = {
  "likely-error": { high: 900, medium: 700 },
  "worth-asking": { high: 500, medium: 350 },
} as const;
const EFFORT = { low: 1, medium: 2, high: 3 } as const;

/** BR9.1: high or medium confidence, a flagged class, kind finding, not marked Not pursuing. */
export function isActionable(f: StoredFinding, marks: Marks = {}): boolean {
  return (
    f.kind === "finding" &&
    f.confidence !== "low" &&
    f.findingClass !== "explained" &&
    marks[f.findingId]?.mark !== "not-pursuing"
  );
}

function likelihood(f: StoredFinding): number {
  if (f.findingClass === "explained" || f.confidence === "low") return 0;
  return LIKELIHOOD[f.findingClass][f.confidence];
}

/** BR9.2: amount x likelihood / effort, compared by cross-multiplying, then the fixed tie-break. */
export function compareRank(a: StoredFinding, b: StoredFinding): number {
  const left = BigInt(a.affectedAmount) * BigInt(likelihood(a)) * BigInt(EFFORT[b.effort]);
  const right = BigInt(b.affectedAmount) * BigInt(likelihood(b)) * BigInt(EFFORT[a.effort]);
  if (left !== right) return left > right ? -1 : 1;
  return (
    b.affectedAmount - a.affectedAmount ||
    (a.findingClass === b.findingClass ? 0 : a.findingClass === "likely-error" ? -1 : 1) ||
    byText(a.plainName, b.plainName) ||
    byText(a.findingId, b.findingId)
  );
}

/** The Top 3 (BR9.1, BR9.2): fewer than three gives a shorter list, never a filler. */
export function topThree(findings: readonly StoredFinding[], marks: Marks = {}): StoredFinding[] {
  return findings
    .filter((f) => isActionable(f, marks))
    .sort(compareRank)
    .slice(0, 3);
}

/** The findings a query, refund or grievance letter uses (BR10.2): Will ask, else actionable. */
export function chosenFindings(
  findings: readonly StoredFinding[],
  marks: Marks = {},
): StoredFinding[] {
  const willAsk = findings.filter(
    (f) =>
      marks[f.findingId]?.mark === "will-ask" &&
      f.confidence !== "low" &&
      f.kind === "finding" &&
      f.findingClass !== "explained",
  );
  const chosen = willAsk.length > 0 ? willAsk : findings.filter((f) => isActionable(f, marks));
  return [...chosen].sort(compareRank);
}

/** The findings one letter type lists (BR10.2; R-15). */
export function findingsForLetter(
  type: LetterType,
  findings: readonly StoredFinding[],
  marks: Marks = {},
): StoredFinding[] {
  const chosen = chosenFindings(findings, marks);
  switch (type) {
    case "billing-query-list":
    case "grievance-escalation":
      return chosen;
    case "revised-bill-or-refund":
      return chosen.filter((f) => f.findingClass === "likely-error");
    default:
      // A document request lists the findings that need it; never a guidance finding (R-15).
      return findings
        .filter(
          (f) =>
            f.kind === "finding" &&
            f.findingClass !== "explained" &&
            f.letterKinds.includes(type) &&
            marks[f.findingId]?.mark !== "not-pursuing",
        )
        .sort(compareRank);
  }
}

/** The letters offered, in order (BR10.2, BR10.3). */
export function letterOffers(
  findings: readonly StoredFinding[],
  billStage: string | undefined,
  marks: Marks = {},
): LetterType[] {
  const offered = LETTER_TYPES.filter((type) => {
    if (type === "grievance-escalation") return findings.some((f) => f.kind === "finding");
    return findingsForLetter(type, findings, marks).length > 0;
  });
  if (billStage === "already-paid" && offered.includes("revised-bill-or-refund")) {
    return ["revised-bill-or-refund", ...offered.filter((t) => t !== "revised-bill-or-refund")];
  }
  return offered;
}
