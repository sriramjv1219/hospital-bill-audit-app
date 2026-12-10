import "@/units/findings-report/boundary";
import { z } from "zod";
import { LETTER_TYPES } from "@/contracts/server/schemas/reportContent";
import { Category } from "@/contracts/server/vocabulary/vocabulary";
import { FOLLOW_UP_WHOM } from "@/units/findings-report/model/stored";

/*
 * The text catalogue's entry types (entities.md Part 3; TS-1, TS-2). Templates are typed lists of
 * pieces: a fixed string, or a slot the builder fills. A slot that holds text read from a bill is
 * never free-form in the template, so the wording checks run on the fixed text with a neutral
 * token in place of the bill text (BR12.5).
 */

/** The slots a template may name (TS-1). */
export const TEMPLATE_SLOTS = [
  "location",
  "description",
  "hospital",
  "amount",
  "billed",
  "expected",
  "difference",
  "reference",
  "lineCount",
  "settlingDocument",
  "date",
  "billNumbers",
  "findingSentences",
  "familyName",
  "familyContact",
  "patientName",
] as const;
/** A template slot. */
export type TemplateSlot = (typeof TEMPLATE_SLOTS)[number];

/** The slots that hold text read from a bill, replaced by a neutral token before checks (BR12.5). */
export const BILL_TEXT_SLOTS: readonly TemplateSlot[] = ["location", "description", "hospital"];

/** One piece of a template: fixed text, a slot, or a named fact of the check result. */
export const TemplatePiece = z.union([
  z.string().min(1).max(2000),
  z.strictObject({ slot: z.enum(TEMPLATE_SLOTS) }),
  z.strictObject({ fact: z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/) }),
]);
/** A template: the pieces in order (TS-1). */
export const Template = z.array(TemplatePiece).min(1).max(40);

/** One follow-up action template (entities.md FollowUpAction). */
export const ActionTemplate = z.strictObject({
  ask: Template,
  whom: z.enum(FOLLOW_UP_WHOM),
  attach: z.array(z.string().min(1).max(200)).max(10),
  byWhen: z.string().min(1).max(200).optional(),
});

/** How one check is presented (entities.md CheckProfile; BR1.3). */
export const CheckProfile = z.strictObject({
  checkId: z.string().regex(/^chk_[a-z]{2,3}-\d{2}$/),
  plainName: z.string().min(1).max(120),
  defaultCategory: Category,
  letterKinds: z.array(z.enum(LETTER_TYPES)).max(LETTER_TYPES.length),
  explanation: Template,
  observation: Template,
  concern: Template,
  actions: z.array(ActionTemplate).min(1).max(5),
  letterSentence: Template,
  deskSentence: Template,
  /** The result facts its templates read; a missing fact withholds the finding (BR1.3). */
  factsUsed: z.array(z.string().regex(/^[a-z][A-Za-z0-9]{0,39}$/)).max(16),
  /** A plain note on how much work the follow-up is, shown beside the effort (BR9.2). */
  effortNote: z.string().min(1).max(200),
  /** The document type the "Add a document" action asks for, when the check can need one. */
  documentType: z.string().min(1).max(64).optional(),
});

/** One letter template, with its bereaved variant (entities.md LetterTemplate; BR10.1). */
export const LetterTemplate = z.strictObject({
  templateId: z.string().regex(/^letter-[a-z-]{3,60}$/),
  letterType: z.enum(LETTER_TYPES),
  addressedTo: z.enum(["billing-desk", "patient-relations", "medical-superintendent"]),
  title: z.string().min(1).max(200),
  body: Template,
  bereavedBody: Template,
  /** Kept outside the editable body (BR10.5). */
  disclaimer: z.string().min(1).max(2000),
  version: z.string().min(1).max(64),
});

/** The guidance topics (entities.md GuidanceText). */
export const GUIDANCE_TOPICS = [
  "limitations",
  "scope",
  "disclaimer",
  "next-time",
  "after-payment",
  "complex",
  "nppa-pointer",
  "no-findings",
  "not-run-reason",
  "folded-group",
] as const;

/** One guidance text, with an optional bereaved variant (entities.md GuidanceText; BR13.3). */
export const GuidanceText = z.strictObject({
  guidanceId: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  topic: z.enum(GUIDANCE_TOPICS),
  text: z.string().min(1).max(2000),
  bereaved: z.string().min(1).max(2000).optional(),
  version: z.string().min(1).max(64),
});

/** One glossary term (entities.md GlossaryTerm; AC5.5.1). */
export const GlossaryTerm = z.strictObject({
  termId: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  term: z.string().min(1).max(64),
  forms: z.array(z.string().min(1).max(64)).min(1).max(10),
  plainExplanation: z.string().min(1).max(200),
  version: z.string().min(1).max(64),
});

/** One wording rule (entities.md WordingRule; BR12.1 to BR12.3). */
export const WordingRule = z.strictObject({
  wordingRuleId: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  kind: z.enum(["banned-term", "withholding-phrase", "hedge-word"]),
  pattern: z.string().min(1).max(200),
  replacementAdvice: z.string().min(1).max(200).optional(),
  version: z.string().min(1).max(64),
});

export type TemplatePiece = z.output<typeof TemplatePiece>;
export type Template = z.output<typeof Template>;
export type ActionTemplate = z.output<typeof ActionTemplate>;
export type CheckProfile = z.output<typeof CheckProfile>;
export type LetterTemplate = z.output<typeof LetterTemplate>;
export type GuidanceText = z.output<typeof GuidanceText>;
export type GlossaryTerm = z.output<typeof GlossaryTerm>;
export type WordingRule = z.output<typeof WordingRule>;
