// The case form of M5 and its exact `PUT /case` body (W14 steps 2, 3 and 8; BR6.1, BR6.2). The
// form holds the text the family sees; `caseBody` sends only the fields that hold a value, with
// dates converted from DD/MM/YYYY to YYYY-MM-DD, and never a time (bill-analysis BR6.6).
import type { CaseView } from "@/contracts/types/shapes";
import type { TextKey } from "@/text/catalogue";
import {
  ddmmyyyyToIso,
  dischargeBeforeAdmission,
  isoToDdmmyyyy,
} from "@/units/family-ui/lines/dates";

/** The treatments and payment modes `PUT /case` accepts (C1 CaseConfirmation). */
export const TREATMENTS = ["planned", "emergency"] as const;
export const PAYMENT_MODES = ["self-pay", "reimbursement", "cashless"] as const;

/** The longest text each free-text field takes (C1 CaseConfirmation). */
export const TEXT_LIMITS = { hospitalName: 200, hospitalCity: 100, insurerOrTpa: 200 } as const;

/** The case fields as the family sees and edits them. */
export interface CaseForm {
  readonly hospitalName: string;
  readonly hospitalCity: string;
  readonly admissionDate: string;
  readonly dischargeDate: string;
  readonly treatmentType: string;
  readonly paymentMode: string;
  readonly insurerOrTpa: string;
}

/** The fields of the form, in screen order. */
export const CASE_FORM_FIELDS = [
  "hospitalName",
  "hospitalCity",
  "admissionDate",
  "dischargeDate",
  "treatmentType",
  "paymentMode",
  "insurerOrTpa",
] as const satisfies readonly (keyof CaseForm)[];

export type CaseFormField = (typeof CASE_FORM_FIELDS)[number];

/** A confidence below this, on a value the family has not confirmed, says "We weren't sure". */
export const LOW_CONFIDENCE = 0.8;

function listed<T extends string>(list: readonly T[], value: string | undefined): string {
  return value !== undefined && (list as readonly string[]).includes(value) ? value : "";
}

/** The form pre-filled from `GET /case` (BR6.1): an absent field is empty, dates as DD/MM/YYYY. */
export function formOf(view: CaseView): CaseForm {
  return {
    hospitalName: view.hospitalName?.value ?? "",
    hospitalCity: view.hospitalCity?.value ?? "",
    admissionDate: view.admissionDate ? isoToDdmmyyyy(view.admissionDate.value) : "",
    dischargeDate: view.dischargeDate ? isoToDdmmyyyy(view.dischargeDate.value) : "",
    treatmentType: listed(TREATMENTS, view.treatmentType?.value),
    paymentMode: listed(PAYMENT_MODES, view.paymentMode?.value),
    insurerOrTpa: view.insurerOrTpa?.value ?? "",
  };
}

/** True when the field was read with low confidence and nobody has confirmed it (BR6.1). */
export function notSure(view: CaseView, field: CaseFormField): boolean {
  const read = view[field];
  return read !== undefined && !read.confirmed && read.confidence < LOW_CONFIDENCE;
}

/** The problem of one field, or undefined when it is fine (an empty field is fine: it is left out). */
export function fieldProblem(form: CaseForm, field: CaseFormField): TextKey | undefined {
  const text = form[field].trim();
  if (text === "") return undefined;
  if (field === "admissionDate" || field === "dischargeDate") {
    if (ddmmyyyyToIso(text) === undefined) return "family.confirm.need-date";
    if (field === "dischargeDate") {
      const admission = ddmmyyyyToIso(form.admissionDate);
      if (dischargeBeforeAdmission(admission, ddmmyyyyToIso(text))) {
        return "family.confirm.discharge-before";
      }
    }
    return undefined;
  }
  if (field === "hospitalName" || field === "hospitalCity" || field === "insurerOrTpa") {
    return text.length > TEXT_LIMITS[field] ? "family.confirm.too-long" : undefined;
  }
  return undefined;
}

/** Every problem of the form, by field, in screen order. */
export function formProblems(form: CaseForm): Partial<Record<CaseFormField, TextKey>> {
  const problems: Partial<Record<CaseFormField, TextKey>> = {};
  for (const field of CASE_FORM_FIELDS) {
    const problem = fieldProblem(form, field);
    if (problem) problems[field] = problem;
  }
  return problems;
}

/**
 * The exact `PUT /case` body (BR6.2): each field that holds a value, trimmed, with ISO dates, and
 * `billStage` only when the family confirms the unchanged stage on a mismatch. An empty field is
 * left out, so the body never carries an empty string; no time is ever sent.
 */
export function caseBody(form: CaseForm, confirmedStage?: string): Record<string, string> {
  const body: Record<string, string> = {};
  for (const field of CASE_FORM_FIELDS) {
    const text = form[field].trim();
    if (text === "") continue;
    if (field === "admissionDate" || field === "dischargeDate") {
      const iso = ddmmyyyyToIso(text);
      if (iso) body[field] = iso;
      continue;
    }
    body[field] = text;
  }
  if (confirmedStage) body.billStage = confirmedStage;
  return body;
}

/** The stage the documents look like when the family's answer does not fit them (BR3.5). */
export function foundStage(answer: string): string {
  return answer === "still-in-hospital" ? "at-discharge" : "still-in-hospital";
}
