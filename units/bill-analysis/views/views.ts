import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type {
  CaseView,
  ConfidentValue,
  ConsentedClinicalSummary,
  LineView,
  LinesView,
} from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import type {
  BillLine,
  BillModel,
  CaseDetailField,
  CaseField,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import { heldFieldsOf } from "@/units/bill-analysis/builder/lineState";
import { formatAmount } from "@/units/bill-analysis/parse/amounts";
import type { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";

/*
 * W7, the views and the consented extract (functional-spec.md section 12; BR16.3, BR16.4). Values
 * are returned in canonical form: amounts in rupees with two decimals ("7500.00"), dates as ISO
 * calendar dates, times as UTC instants, quantities as decimals. A value that did not parse is
 * returned as printed, with its low confidence. This unit holds no user-facing text: wording and
 * formatting for the family belong to family-ui (NFR13.1).
 */

const CASE_VIEW_FIELDS = [
  "hospitalName",
  "hospitalCity",
  "admissionDate",
  "admissionTime",
  "dischargeDate",
  "dischargeTime",
  "treatmentType",
  "paymentMode",
  "insurerOrTpa",
] as const satisfies readonly CaseDetailField[];

/** A case field as shown, or nothing when it has no value, so the screen asks for it (AC3.1.3). */
function caseValue(field: CaseField | undefined): ConfidentValue | undefined {
  if (!field || field.value === undefined) return undefined;
  return { value: field.value, confidence: field.confidence, confirmed: field.confirmed };
}

/** The case view (W7 `viewCase`): each detail with its confidence and confirmation. */
export function caseViewOf(model: BillModel): CaseView {
  const view: CaseView = {
    billStageMismatch: model.case.billStageMismatch,
    detailsConfirmed: model.case.detailsConfirmed,
  };
  for (const field of CASE_VIEW_FIELDS) {
    const value = caseValue(model.case[field]);
    if (value) view[field] = value;
  }
  if (model.case.billStage) view.billStage = model.case.billStage;
  return view;
}

/** A value as shown: canonical text when it parsed, else as printed. */
function shown<T>(value: ValueRead<T>, format: (v: T) => string): ConfidentValue {
  return {
    value: (value.value !== undefined ? format(value.value) : value.printed).slice(0, 2000),
    confidence: value.confidence,
    confirmed: value.confirmed,
  };
}

const money = (paise: number) => formatAmount(paise);
const decimal = (n: number) => String(n);
const text = (s: string) => s;

/**
 * One line as shown (BR16.3): original and standard description, amounts with confidence, and,
 * since CN-FU8, the printed MRP and which fields hold the line while it is to confirm.
 */
export function lineViewOf(line: BillLine, settings: AnalysisSettings): LineView {
  const view = consentedLineOf(line);
  const held = line.toConfirm ? heldFieldsOf(line, settings) : [];
  return {
    ...view,
    ...(line.mrp ? { mrp: shown(line.mrp, money) } : {}),
    ...(held.length > 0 ? { heldBy: held } : {}),
  };
}

/**
 * One line as the consented extract holds it (CN-FU8; NFR8.7; family-ui Functional Design R-15):
 * `lineViewOf` without `heldBy` and `mrp`, so the extract's shape does not change.
 */
export function consentedLineOf(line: BillLine): LineView {
  return {
    lineId: line.lineId,
    sourcePage: line.sourcePage,
    originalDescription: line.originalDescription,
    ...(line.standardDescription ? { standardDescription: line.standardDescription } : {}),
    matchStatus: line.matchStatus,
    category: line.category,
    lineKind: line.lineKind,
    ...(line.serviceDate ? { serviceDate: shown(line.serviceDate, text) } : {}),
    ...(line.quantity ? { quantity: shown(line.quantity, decimal) } : {}),
    ...(line.unitRate ? { unitRate: shown(line.unitRate, money) } : {}),
    ...(line.grossAmount ? { grossAmount: shown(line.grossAmount, money) } : {}),
    ...(line.discount ? { discount: shown(line.discount, money) } : {}),
    ...(line.tax ? { tax: shown(line.tax, money) } : {}),
    netAmount: shown(line.netAmount, money),
    confirmed: line.confirmed,
    toConfirm: line.toConfirm,
    correctedByUser: line.correctedByUser,
  };
}

/** The lines of the checked bills, in bill and line order. */
function checkedLines(model: BillModel): BillLine[] {
  const order = new Map(
    model.billDocuments.filter((d) => d.checked).map((d, i) => [d.billDocumentId, i]),
  );
  return model.lines
    .filter((l) => order.has(l.billDocumentId))
    .sort(
      (a, b) => order.get(a.billDocumentId)! - order.get(b.billDocumentId)! || a.order - b.order,
    );
}

/**
 * The lines view (W7 `viewLines`; BR16.3): every line of the checked bills, the "could not be
 * read" list of those bills with page and reason (empty when there is none, so no list is shown,
 * AC3.6.3), and the IDs of the lines to confirm (AC3.4.1).
 */
export function linesViewOf(model: BillModel): LinesView {
  const lines = checkedLines(model);
  const checked = new Set(
    model.billDocuments.filter((d) => d.checked).map((d) => d.billDocumentId),
  );
  return {
    lines: lines.map((l) => lineViewOf(l, model.settings)),
    unreadLines: model.unreadLines
      .filter((u) => u.billDocumentId !== undefined && checked.has(u.billDocumentId))
      .map((u) => ({ sourcePage: u.sourcePage, reason: u.reason })),
    toConfirm: lines.filter((l) => l.toConfirm).map((l) => l.lineId),
  };
}

/** What the consented extract holds (C10 `consentedExtract`; change note CN-30). */
export interface ConsentedExtract {
  readonly case: CaseView;
  readonly lines: LineView[];
  readonly clinicalSummary: ConsentedClinicalSummary;
}

/**
 * The consented extract (W7; BR16.4): the case without identifiers but with the age band and
 * gender, the lines of the checked bills, and the clinical summary as matched standard names and
 * not-on-list counts (change note CN-30). Nothing from a page reading's header is included, so none
 * of the six restricted values can be (FR2.6; NFR8.3). feedback-insights then replaces dates with
 * the day of the stay (D-US21).
 *
 * The diagnoses and procedures as read never leave the unit (feedback-insights BR5.14): the build
 * matches them against the snapshot's `procedure-term` and `diagnosis-term` lists
 * (`clinicalTerms.ts`) and keeps only the result on the model.
 */
export function consentedExtractOf(model: BillModel): ConsentedExtract {
  return {
    case: {
      ...caseViewOf(model),
      ...(model.case.patientAgeBand ? { patientAgeBand: model.case.patientAgeBand } : {}),
      ...(model.case.patientGender ? { patientGender: model.case.patientGender } : {}),
    },
    lines: checkedLines(model).map(consentedLineOf),
    clinicalSummary: model.clinicalTerms ?? unmatchedSummary(model),
  };
}

/** A model built before CN-30 has no matched terms: every read value counts as not on the list. */
function unmatchedSummary(model: BillModel): ConsentedClinicalSummary {
  const count = (list: readonly ValueRead<string>[] | undefined) =>
    (list ?? []).filter((v) => v.value !== undefined).length;
  return {
    procedures: [],
    diagnoses: [],
    proceduresNotOnList: count(model.clinicalSummary?.procedures),
    diagnosesNotOnList: count(model.clinicalSummary?.diagnosis),
  };
}

/** `viewCase`: `NOT_FOUND` when the session has no case. */
export async function viewCase(
  repository: BillModelRepository,
  sessionId: SessionId,
): Promise<Result<CaseView>> {
  const model = await repository.load(sessionId);
  return model.ok ? ok(caseViewOf(model.value)) : model;
}

/** `viewLines`: `NOT_FOUND` when the session has no case. */
export async function viewLines(
  repository: BillModelRepository,
  sessionId: SessionId,
): Promise<Result<LinesView>> {
  const model = await repository.load(sessionId);
  return model.ok ? ok(linesViewOf(model.value)) : model;
}

/** `consentedExtract`: `NOT_FOUND` when the session has no case. */
export async function consentedExtract(
  repository: BillModelRepository,
  sessionId: SessionId,
): Promise<Result<ConsentedExtract>> {
  const model = await repository.load(sessionId);
  return model.ok ? ok(consentedExtractOf(model.value)) : model;
}
