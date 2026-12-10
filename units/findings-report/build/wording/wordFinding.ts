import "@/units/findings-report/boundary";
import type { Paragraph } from "@/contracts/types/shapes";
import { clip, render, type SlotValues } from "@/units/findings-report/guard/render";
import { guardText, type GuardContext } from "@/units/findings-report/guard/wordingGuard";
import { formatRupees } from "@/units/findings-report/format/money";
import type { LineIndex } from "@/units/findings-report/build/lineIndex";
import type { GroupedFinding } from "@/units/findings-report/build/types";
import type { CheckProfile, Template } from "@/units/findings-report/model/catalogue";
import type { StoredFollowUp } from "@/units/findings-report/model/stored";
import { guidance } from "@/units/findings-report/wording/guidance";
import { FAMILY_DOCUMENTS, TEXT } from "@/units/findings-report/wording/labels";

/*
 * Words one finding from its check profile and facts (BR1.3, BR6.3, BR6.5, BR12.3 to BR12.5).
 * Every generated text passes the WordingGuard with the finding's class, confidence and location
 * as context; text quoted from the bill is a neutral token while the guard runs. A failure is a
 * `wording` withholding, never a finding shown with bad wording.
 */

/** A paragraph of one plain segment; glossary terms are applied when content is served (BR12.8). */
export function paragraph(text: string): Paragraph {
  return { segments: [{ text }] };
}

/** The finding's words. */
export interface FindingWords {
  readonly explanation: Paragraph;
  readonly observation: Paragraph;
  readonly potentialConcern: Paragraph;
  readonly followUpActions: StoredFollowUp[];
  readonly letterSentence: string;
  readonly deskSentence: string;
}

/** Why a finding could not be worded: the field name only, for the log (R-25). */
export type WordingFailure = { readonly fieldName: string };

const DESCRIPTION_MAX = 120;

/** The slot values of one finding. */
function slotsOf(f: GroupedFinding, profile: CheckProfile, index: LineIndex): SlotValues {
  const first = f.lineIds[0];
  const line = first ? index.line(first) : undefined;
  const location = first
    ? (index.locationOf(first) ?? index.documentLocation(index.primaryDoc()))
    : index.documentLocation(index.primaryDoc());
  const description = line?.descriptionAsRead.trim()
    ? clip(line.descriptionAsRead.trim(), DESCRIPTION_MAX)
    : profile.plainName;
  return {
    slots: {
      location,
      description,
      hospital: index.details.hospitalName ?? TEXT.hospitalPlaceholder,
      amount: formatRupees(f.affectedAmount),
      lineCount: String(f.lineIds.length),
      ...(f.billed !== undefined ? { billed: formatRupees(f.billed) } : {}),
      ...(f.expected !== undefined ? { expected: formatRupees(f.expected) } : {}),
      ...(f.difference !== undefined ? { difference: formatRupees(f.difference) } : {}),
      ...(f.settlingDocument ? { settlingDocument: TEXT.documentName(f.settlingDocument) } : {}),
    },
    facts: f.facts,
  };
}

/** Fills one template and checks it; undefined when a slot is empty or the guard refuses it. */
function filled(template: Template, values: SlotValues, context: GuardContext): string | undefined {
  const out = render(template, values);
  if (out.missing.length > 0) return undefined;
  return guardText(out.checkText, context).length === 0 ? out.text : undefined;
}

/** Words a finding, or names the field that failed (BR12.5). */
export function wordFinding(
  f: GroupedFinding,
  profile: CheckProfile,
  complexLabel: boolean,
  index: LineIndex,
): FindingWords | WordingFailure {
  for (const fact of profile.factsUsed) {
    if (f.facts[fact] === undefined) return { fieldName: fact };
  }
  const values = slotsOf(f, profile, index);
  const hedge: GuardContext = {
    findingClass: f.findingClass,
    confidence: f.confidence,
    mustHedge: true,
  };
  const cite = "[location]";
  const explanation = filled(profile.explanation, values, {});
  const observation = filled(profile.observation, values, { ...hedge, citation: cite });
  const concern = complexLabel ? guidance("complex") : filled(profile.concern, values, hedge);
  const letterSentence = filled(profile.letterSentence, values, { citation: cite });
  const desk = filled(profile.deskSentence, values, {});
  if (!explanation || !observation || !concern || !letterSentence || !desk) {
    return { fieldName: !explanation ? "explanation" : "wording" };
  }
  if ([...desk].length > 220 || [...letterSentence].length > 1000) return { fieldName: "wording" };
  const actions: StoredFollowUp[] = [];
  if (complexLabel) {
    actions.push({
      ask: paragraph(TEXT.complexAsk),
      whom: "patient-relations",
      attach: ["The bill"],
    });
  } else {
    for (const action of profile.actions) {
      const ask = filled(action.ask, values, {});
      if (!ask) return { fieldName: "wording" };
      actions.push({
        ask: paragraph(ask),
        whom: action.whom,
        attach: [...action.attach],
        ...(action.byWhen ? { byWhen: action.byWhen } : {}),
      });
    }
  }
  if (f.settlingDocument) {
    const name = TEXT.documentName(f.settlingDocument);
    const family = FAMILY_DOCUMENTS.includes(f.settlingDocument);
    actions.push({
      ask: paragraph(family ? TEXT.addDocument(name) : TEXT.askForDocument(name)),
      whom: family ? "family" : "billing-desk",
      attach: [],
    });
  }
  return {
    explanation: paragraph(explanation),
    observation: paragraph(observation),
    potentialConcern: paragraph(concern),
    followUpActions: actions,
    letterSentence,
    deskSentence: desk,
  };
}
