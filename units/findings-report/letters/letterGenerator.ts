import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { GeneratedLetter, LetterType } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { formatIstDate } from "@/units/findings-report/format/dateTime";
import { render, neutralToken } from "@/units/findings-report/guard/render";
import { guardText } from "@/units/findings-report/guard/wordingGuard";
import type { LetterTemplate } from "@/units/findings-report/model/catalogue";
import type { RevisionData } from "@/units/findings-report/publish/revisionData";
import {
  findingsForLetter,
  letterOffers,
  type Marks,
} from "@/units/findings-report/report/ranking";
import { CONTENT_VERSION } from "@/units/findings-report/wording/contentVersion";
import { TEXT } from "@/units/findings-report/wording/labels";
import { LETTER_TEMPLATES } from "@/units/findings-report/wording/letters/templates";

/*
 * The LetterGenerator (W6; BR10.1 to BR10.7; R-08, R-15). A letter is built from the served
 * revision and the marks held now, dated in IST, with placeholders for the family's own details,
 * and checked by the WordingGuard. Only findings of kind finding with class Likely error or Worth
 * asking enter a query, refund or grievance letter, so a guidance finding marked Will ask never
 * does. Nothing is stored or logged but the event; the letter itself is only returned (ADR-007).
 */

/** What a letter is built from. */
export interface LetterInput {
  readonly data: RevisionData;
  readonly purpose: "first-look" | "full";
  readonly marks: Marks;
  readonly letterType: LetterType;
  readonly patientDeceased: boolean;
  /** The moment the letter is dated, as an ISO instant. */
  readonly now: string;
  /** The template lookup; the catalogue's by default (tests inject a failing one). */
  readonly templates?: readonly LetterTemplate[];
}

const MAX_TEXT = 22_100;

/** The bill numbers of the bills in the case total, else a placeholder. */
function billNumbers(data: RevisionData): string {
  const numbers = data.details.billDocuments
    .filter((d) => d.inCaseTotal && d.billNumber)
    .map((d) => d.billNumber!);
  return numbers.length > 0 ? numbers.join(", ") : TEXT.billNumbersPlaceholder;
}

/** Builds one letter (W6). */
export function buildLetter(input: LetterInput): Result<GeneratedLetter> {
  const started = Date.now();
  if (input.purpose !== "full") {
    // R-08: letters wait for a full run's revision.
    return fail("VALIDATION_FAILED", "letters are ready once the full check has finished");
  }
  const { data, marks, letterType } = input;
  const offered = letterOffers(data.findings, data.details.billStage, marks);
  if (!offered.includes(letterType)) return fail("VALIDATION_FAILED", "this letter is not offered");
  const template = (input.templates ?? LETTER_TEMPLATES).find((t) => t.letterType === letterType);
  if (!template) return fail("INTERNAL", "no template for this letter");
  let chosen = findingsForLetter(letterType, data.findings, marks);
  if (chosen.length === 0 && letterType === "grievance-escalation") {
    // The grievance letter is offered whenever there is a finding (BR10.2); with none chosen it
    // lists the findings of kind finding the family has not set aside.
    chosen = data.findings.filter(
      (f) =>
        f.kind === "finding" &&
        f.findingClass !== "explained" &&
        marks[f.findingId]?.mark !== "not-pursuing",
    );
  }
  const sentences = chosen.map((f) => `- ${f.letterSentence}`).join("\n");
  const findingSentences = sentences
    ? `${TEXT.findingsHeading}\n${sentences}`
    : TEXT.findingsHeading;
  const slots = {
    date: formatIstDate(input.now),
    hospital: data.details.hospitalName ?? TEXT.hospitalPlaceholder,
    patientName: TEXT.patientPlaceholder,
    billNumbers: billNumbers(data),
    findingSentences,
    familyName: TEXT.familyNamePlaceholder,
    familyContact: TEXT.familyContactPlaceholder,
  };
  const body = input.patientDeceased ? template.bereavedBody : template.body;
  const out = render(body, { slots });
  // The finding sentences were checked when the finding was built; the letter's own words are
  // checked here, with the bill-derived slots as neutral tokens (BR12.5).
  const check = render(body, {
    slots: { ...slots, findingSentences: neutralToken("findingSentences") },
  });
  if (
    out.missing.length > 0 ||
    guardText(check.checkText, {}).length > 0 ||
    guardText(template.disclaimer, {}).length > 0
  ) {
    log("letter-wording-failed", { templateId: template.templateId });
    return fail("INTERNAL", "the letter could not be prepared");
  }
  const text = `${template.title}\n\n${out.text}\n\n${template.disclaimer}`;
  if (out.text.length > 20_000 || text.length > MAX_TEXT) {
    return fail("VALIDATION_FAILED", "the letter is too long");
  }
  log("letter-generated", { durationMs: Date.now() - started, letterType });
  return ok({
    letterType,
    title: template.title,
    body: out.text,
    disclaimer: template.disclaimer,
    text,
    contentVersion: CONTENT_VERSION,
  });
}
