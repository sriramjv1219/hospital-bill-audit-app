import "@/units/findings-report/boundary";
import { normalise, problemsIn } from "@/units/findings-report/checkWording";
import { HEDGE_WORDS } from "@/units/findings-report/wording/hedges";

/*
 * The WordingGuard (BR12.1 to BR12.5): runs on every text findings-report generates, before it is
 * stored or returned. It shares the device check's word-start matcher for banned words and
 * withholding phrases, and adds the hedge and citation checks, which need the finding's class,
 * confidence and location. Text quoted from the bill (descriptions, the hospital name) is replaced
 * by a neutral token before the checks run (BR12.1).
 */

/** The context the hedge and citation checks need. */
export interface GuardContext {
  readonly findingClass?: "likely-error" | "worth-asking" | "explained";
  readonly confidence?: "high" | "medium" | "low";
  /** Whether this text must hedge when the class and confidence ask for it (observation, concern). */
  readonly mustHedge?: boolean;
  /** The location text this text must cite (observation, letter sentence). */
  readonly citation?: string;
}

/** One guard problem. */
export interface GuardProblem {
  readonly kind: "banned-term" | "withholding-phrase" | "missing-hedge" | "missing-citation";
}

const NOT_WORD = "(?<![\\p{L}\\p{N}])";
const HEDGE = new RegExp(
  `${NOT_WORD}(?:${HEDGE_WORDS.map((w) => w.replace(/\s+/g, "\\s+")).join("|")})(?![\\p{L}\\p{N}])`,
  "u",
);

/** Whether the class and confidence require a hedge (BR12.3). */
export function needsHedge(
  findingClass: GuardContext["findingClass"],
  confidence: GuardContext["confidence"],
): boolean {
  return findingClass === "worth-asking" || (confidence !== undefined && confidence !== "high");
}

/** Checks one generated text; `text` has bill-quoted parts already replaced by neutral tokens. */
export function guardText(text: string, context: GuardContext = {}): GuardProblem[] {
  const normalised = normalise(text);
  const problems: GuardProblem[] = problemsIn(normalised, text).map((p) => ({ kind: p.kind }));
  if (
    context.mustHedge &&
    needsHedge(context.findingClass, context.confidence) &&
    !HEDGE.test(normalised.text)
  ) {
    problems.push({ kind: "missing-hedge" });
  }
  if (context.citation !== undefined && !text.includes(context.citation)) {
    problems.push({ kind: "missing-citation" });
  }
  return problems;
}

/** True when the text passes every check for its context. */
export function passesGuard(text: string, context: GuardContext = {}): boolean {
  return guardText(text, context).length === 0;
}
