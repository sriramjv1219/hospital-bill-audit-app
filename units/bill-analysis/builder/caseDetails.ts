import "server-only";
import type { ReadValue } from "@/contracts/types/shapes";
import type { CaseDetailField, CaseField, CaseRecord } from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import { headerText, type PageInBuild } from "@/units/bill-analysis/builder/pages";
import { parseDateTime } from "@/units/bill-analysis/parse/dates";
import {
  belowLine,
  dateValue,
  lowLine,
  textValue,
  timeValue,
} from "@/units/bill-analysis/parse/values";

/*
 * W2 step 9: case details (BR3.9, BR3.10). Each detail comes from the primary bill's header, else
 * another bill, else the discharge summary, with its confidence; a detail no document holds is
 * left out so the family is asked to fill it in (AC3.1.3). Patient identifiers stay sealed in the
 * page readings (BR1.7): the case keeps only the age band (ageBand.ts) and gender.
 */

/** The reading field names each case detail is read from. */
const SOURCE_FIELDS: Readonly<Record<CaseDetailField, readonly string[]>> = {
  hospitalName: ["hospitalName"],
  hospitalCity: ["hospitalCity"],
  admissionDate: ["admissionDate"],
  admissionTime: ["admissionTime"],
  dischargeDate: ["dischargeDate"],
  dischargeTime: ["dischargeTime"],
  treatmentType: ["treatmentType", "admissionType"],
  paymentMode: ["paymentMode"],
  insurerOrTpa: ["insurerOrTpa", "insurer", "tpa"],
};

/** The value of a field on a page: header fields, then discharge-summary fields. */
function fieldOn(page: PageInBuild, fields: readonly string[]): ReadValue | undefined {
  for (const field of fields) {
    const header = headerText(page.record, field);
    if (header) return header;
    const summary = page.record.dischargeSummaryFields.find(
      (v) => v.field === field && v.text.trim().length > 0,
    );
    if (summary) return summary;
  }
  return undefined;
}

/** The first page, in source order, that holds one of the fields. */
function holder(sources: readonly PageInBuild[], fields: readonly string[]) {
  for (const page of sources) {
    const value = fieldOn(page, fields);
    if (value) return { page, value };
  }
  return undefined;
}

/** Treatment type only from explicit printed words (BR3.9). */
function treatmentWord(text: string): "planned" | "emergency" | undefined {
  if (/\bemergency\b|\bcasualty\b/i.test(text)) return "emergency";
  if (/\bplanned\b|\belective\b/i.test(text)) return "planned";
  return undefined;
}

/** Payment mode only from explicit printed words (BR3.9). */
function paymentWord(text: string): "cashless" | "reimbursement" | "self-pay" | undefined {
  if (/\bcashless\b/i.test(text)) return "cashless";
  if (/\breimbursement\b/i.test(text)) return "reimbursement";
  if (/\bself[\s-]?pay\b|\bcash\b/i.test(text)) return "self-pay";
  return undefined;
}

/** Gender kept only as female, male or other (BR3.10). */
export function genderOf(text: string): "female" | "male" | "other" | undefined {
  const t = text.normalize("NFKC").trim().toLowerCase();
  if (/^(?:f|female|woman|girl)$/.test(t)) return "female";
  if (/^(?:m|male|man|boy)$/.test(t)) return "male";
  if (/^(?:o|other|transgender|tg|non-binary|nonbinary)$/.test(t)) return "other";
  return undefined;
}

/** A case field from a read value: held but unparsed gives no value below the low line. */
function caseField(
  page: PageInBuild,
  value: string | undefined,
  confidence: number,
  line: number,
): CaseField {
  return {
    ...(value !== undefined ? { value } : {}),
    confidence: value !== undefined ? confidence : Math.min(confidence, belowLine(line)),
    source: "read",
    sourceFileId: page.record.fileId,
    confirmed: false,
  };
}

/** What step 9 gives the case: its details, and the patient's gender. */
export type CaseDetails = Pick<CaseRecord, CaseDetailField | "patientGender">;

/**
 * Pre-fills the case details from the documents (BR3.9). `sources` is the build order: the
 * primary bill's pages, then the other bills', then the discharge summary's. `insurerApproved`
 * says whether a bill prints an insurer-approved amount, so a TPA named with an approved amount
 * gives the payment mode cashless (derived).
 */
export function buildCaseDetails(
  sources: readonly PageInBuild[],
  insurerApproved: boolean,
  settings: AnalysisSettings,
): CaseDetails {
  const details: CaseDetails = {};
  const numbers = lowLine("date", settings);
  const text = lowLine("text", settings);

  for (const field of ["hospitalName", "hospitalCity", "insurerOrTpa"] as const) {
    const found = holder(sources, SOURCE_FIELDS[field]);
    if (!found) continue;
    const read = textValue(found.value, settings);
    details[field] = caseField(found.page, read.value?.slice(0, 2000), read.confidence, text);
  }

  for (const [dateField, timeField] of [
    ["admissionDate", "admissionTime"],
    ["dischargeDate", "dischargeTime"],
  ] as const) {
    const foundDate = holder(sources, SOURCE_FIELDS[dateField]);
    const date = foundDate ? dateValue(foundDate.value, settings) : undefined;
    if (foundDate && date) {
      details[dateField] = caseField(foundDate.page, date.value, date.confidence, numbers);
    }
    // A time comes from its own field, or from a date printed with its time.
    const foundTime = holder(sources, SOURCE_FIELDS[timeField]);
    const inDate = foundDate && parseDateTime(foundDate.value.text) ? foundDate : undefined;
    const timeSource = foundTime ?? inDate;
    if (timeSource) {
      const time = timeValue(timeSource.value, date?.value, settings);
      details[timeField] = caseField(timeSource.page, time.value, time.confidence, numbers);
    }
  }

  const treatment = holder(sources, SOURCE_FIELDS.treatmentType);
  const treatmentValue = treatment && treatmentWord(treatment.value.text);
  if (treatment && treatmentValue) {
    details.treatmentType = caseField(
      treatment.page,
      treatmentValue,
      treatment.value.confidence,
      text,
    );
  }

  const payment = holder(sources, SOURCE_FIELDS.paymentMode);
  const paymentValue = payment && paymentWord(payment.value.text);
  if (payment && paymentValue) {
    details.paymentMode = caseField(payment.page, paymentValue, payment.value.confidence, text);
  } else if (insurerApproved && details.insurerOrTpa?.value) {
    details.paymentMode = {
      value: "cashless",
      confidence: details.insurerOrTpa.confidence,
      source: "derived",
      ...(details.insurerOrTpa.sourceFileId
        ? { sourceFileId: details.insurerOrTpa.sourceFileId }
        : {}),
      confirmed: false,
    };
  }

  const gender = holder(sources, ["patientGender", "gender"]);
  if (gender && gender.value.confidence >= text) {
    const value = genderOf(gender.value.text);
    if (value) details.patientGender = value;
  }
  return details;
}
