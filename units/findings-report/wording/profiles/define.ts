import "@/units/findings-report/boundary";
import { defaultCategoryOf } from "@/units/findings-report/build/screening/defaultCategories";
import type {
  ActionTemplate,
  CheckProfile,
  Template,
} from "@/units/findings-report/model/catalogue";
import type { LetterType } from "@/contracts/types/shapes";

/*
 * A compact way to write a check profile (entities.md CheckProfile). Every observation and letter
 * sentence starts with the location of the first evidence line (BR12.4), and every observation and
 * concern carries a hedge word, so the hedge rule holds whatever the finding's class and confidence
 * (BR12.3). Founder-owned wording (NFR17.2).
 *
 * A profile holds wording only. Its default category is read from the rules table in
 * build/screening/defaultCategories.ts (Step 29, founder decision 1), so editing a profile never
 * changes the check-logic digest (NFR16.1). A profile for a check the table does not list is a
 * programming error and fails at load.
 */

export interface ProfileText {
  readonly plainName: string;
  readonly letterKinds?: readonly LetterType[];
  /** What the check looks at, in plain words; two short sentences at most (BR12.7). */
  readonly explanation: string;
  /** What we saw, after the location and description: must hedge (BR12.3). */
  readonly saw: string;
  /** Why it may matter: must hedge (BR12.3). */
  readonly concern: string;
  /** What to ask. */
  readonly ask: string;
  readonly whom?: ActionTemplate["whom"];
  readonly attach?: readonly string[];
  /** The desk sentence's ask: "please correct" or "please explain" wording. */
  readonly desk: string;
  readonly effortNote: string;
  readonly documentType?: string;
}

export function defineProfile(code: string, t: ProfileText): CheckProfile {
  const observation: Template = [{ slot: "location" }, ": ", { slot: "description" }, ". ", t.saw];
  const letterSentence: Template = [
    { slot: "location" },
    ": ",
    { slot: "description" },
    ". ",
    t.ask,
    " (",
    { slot: "amount" },
    ")",
  ];
  const deskSentence: Template = [
    { slot: "location" },
    ": ",
    t.desk,
    " (",
    { slot: "amount" },
    ")",
  ];
  const checkId = `chk_${code.toLowerCase()}`;
  const defaultCategory = defaultCategoryOf(checkId);
  if (defaultCategory === undefined) {
    throw new Error(`defineProfile: ${code} has no default category in the rules table`);
  }
  return {
    checkId,
    plainName: t.plainName,
    defaultCategory,
    letterKinds: [...(t.letterKinds ?? ["billing-query-list"])],
    explanation: [t.explanation],
    observation,
    concern: [t.concern],
    actions: [
      {
        ask: [t.ask],
        whom: t.whom ?? "billing-desk",
        attach: [...(t.attach ?? ["The bill"])],
        byWhen: "Before you pay the final bill, or any time after",
      },
    ],
    letterSentence,
    deskSentence,
    factsUsed: [],
    effortNote: t.effortNote,
    ...(t.documentType ? { documentType: t.documentType } : {}),
  };
}
