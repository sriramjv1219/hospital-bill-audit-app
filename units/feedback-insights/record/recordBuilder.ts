import "@/units/feedback-insights/boundary";
import type {
  CaseView,
  ConsentedClinicalSummary,
  ConsentedFinding,
  LineView,
} from "@/contracts/types/shapes";
import type { PlanChoice } from "@/contracts/server/vocabulary/feedback";
import {
  deleteByOf,
  isAgeBand,
  MAX_CLINICAL_TERMS,
  RecordLine,
  StoredCaseRecord,
  storedHourOf,
  type RecordFinding,
} from "@/units/feedback-insights/model/record";
import type { FindingRating } from "@/units/feedback-insights/model/sessionRows";
import { NOT_RECORDED, type GroupRow } from "@/units/feedback-insights/model/storeRows";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * RecordBuilder (functional-spec section 6.1; BR5.1 to BR5.8, BR5.11 to BR5.14, BR6.1, BR6.2;
 * NFR6.1, NFR8.1, NFR14.2; NFR Design R-14). Pure: it takes the two consented extracts, the
 * session's ratings and plan answer, the record ID and the time, and gives the record and its group
 * rows. It builds the record field by field and never copies an input object, so nothing that is
 * not listed reaches the record (BR5.1): never the line's text as read, its page, a confidence, a
 * confirmation flag, the insurer, payment mode, treatment type, bill stage, any time or the mark.
 */

/** bill-analysis's consented extract (C10 `consentedExtract`, CN-30). */
export interface CaseExtract {
  readonly case: CaseView;
  readonly lines: readonly LineView[];
  readonly clinicalSummary: ConsentedClinicalSummary;
}

/** Everything one record is built from. */
export interface RecordBuildInput {
  readonly caseExtract: CaseExtract;
  readonly findings: readonly ConsentedFinding[];
  readonly ratings: readonly FindingRating[];
  readonly planAnswer?: PlanChoice;
  readonly recordId: string;
  /** The time of the attempt, milliseconds since the epoch, UTC. */
  readonly nowMs: number;
}

/** The record and its group rows, both checked. */
export interface BuiltRecord {
  readonly record: StoredCaseRecord;
  readonly groups: GroupRow[];
}

/** The most characters a stored hospital name may have. */
const HOSPITAL_LIMIT = 200;
/** The most characters a stored city may have. */
const CITY_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAY_OF_STAY = 9999;
const MAX_LENGTH_OF_STAY = 3650;

// ---------- the scrub (BR5.6) ----------

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g;
/** A run of digits separated only by single spaces, hyphens, dots or slashes. */
const DIGIT_RUN = /\d(?:[ ./-]?\d)*/g;
/** Spaces, punctuation and symbols at either end, but never an opening bracket at the start. */
const LEADING_JUNK = /^(?:(?![([{])[\s\p{P}\p{S}])+/u;
/** The same at the end, but never a closing bracket, so "Hospital (Unit 2)" keeps its ")". */
const TRAILING_JUNK = /(?:(?![)\]}])[\s\p{P}\p{S}])+$/u;
/** A bracket pair left empty once its digits were removed, such as "(500034)". */
const EMPTY_BRACKETS = /\(\s*\)|\[\s*\]|\{\s*\}/g;
const LABEL_WORDS = [
  "uhid",
  "mrn",
  "ip",
  "ipd",
  "uid",
  "reg",
  "registration",
  "policy",
  "mobile",
  "phone",
  "ph",
  "tel",
  "email",
  "address",
  "patient",
  "name",
];
const HONORIFICS = [
  "mr",
  "mrs",
  "ms",
  "miss",
  "master",
  "smt",
  "shri",
  "sri",
  "kumari",
  "dr",
  "baby\\s+of",
  "b\\s*/\\s*o",
];
const NOT_WORD = "[^\\p{L}\\p{N}]";
/** A listed word standing alone, case-insensitive (no look-behind: the target is ES2017). */
const IDENTIFYING_WORD = new RegExp(
  `(^|${NOT_WORD})(${[...LABEL_WORDS, ...HONORIFICS].join("|")})($|${NOT_WORD})`,
  "iu",
);

/**
 * A hospital or city value with emails and long digit runs removed, or `undefined` when what is
 * left still looks like an identifier (BR5.6).
 */
export function scrubPlace(raw: string | undefined, limit: number): string | undefined {
  if (raw === undefined) return undefined;
  const withoutEmails = raw.normalize("NFKC").replace(EMAIL, " ");
  // An "@" left after removing emails is checked before the ends are trimmed, so trimming
  // punctuation can never hide it.
  if (withoutEmails.includes("@")) return undefined;
  const value = withoutEmails
    .replace(DIGIT_RUN, (run) => (run.replace(/\D/g, "").length >= 6 ? " " : run))
    .replace(EMPTY_BRACKETS, " ")
    .replace(/\s+/g, " ")
    .replace(LEADING_JUNK, "")
    .replace(TRAILING_JUNK, "");
  if (value.length === 0 || value.length > limit) return undefined;
  if (/\d{4,}/.test(value) || value.includes("@") || IDENTIFYING_WORD.test(value)) {
    return undefined;
  }
  return value;
}

// ---------- strict parsing (BR5.8) ----------

const AMOUNT = /^(-?)(0|[1-9]\d*)\.(\d{2})$/;
const DECIMAL = /^(0|[1-9]\d*)(\.\d+)?$/;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whole paise from the contracts' canonical amount text (`7500.00`), or `undefined`. */
export function strictPaise(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const match = AMOUNT.exec(text);
  if (!match) return undefined;
  const paise = Number(match[2]) * 100 + Number(match[3]);
  if (!Number.isSafeInteger(paise)) return undefined;
  if (match[1] === "-" && paise === 0) return undefined;
  return match[1] === "-" ? -paise : paise;
}

/** A plain decimal number, or `undefined`. */
export function strictQuantity(text: string | undefined): number | undefined {
  if (text === undefined || !DECIMAL.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** Milliseconds of a valid `YYYY-MM-DD` calendar date at 00:00 UTC, or `undefined`. */
export function strictDate(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const match = CALENDAR_DATE.exec(text);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1) return undefined;
  if (back.getUTCDate() !== day) return undefined;
  return ms;
}

/** The day of the stay of a line (BR5.3). */
export function dayOfStayOf(admissionMs: number | undefined, serviceText: string | undefined) {
  const serviceMs = strictDate(serviceText);
  if (admissionMs === undefined || serviceMs === undefined) return "unknown";
  const days = Math.round((serviceMs - admissionMs) / DAY_MS);
  if (days < 0) return "before-admission";
  return days + 1 > MAX_DAY_OF_STAY ? "unknown" : String(days + 1);
}

/** The admission month and length of stay (BR5.4). */
export function stayOf(caseView: CaseView): { admissionMonth?: string; lengthOfStay?: number } {
  const admission = strictDate(caseView.admissionDate?.value);
  if (admission === undefined) return {};
  const admissionMonth = caseView.admissionDate!.value.slice(0, 7);
  const discharge = strictDate(caseView.dischargeDate?.value);
  if (discharge === undefined) return { admissionMonth };
  const lengthOfStay = Math.round((discharge - admission) / DAY_MS);
  if (lengthOfStay < 0 || lengthOfStay > MAX_LENGTH_OF_STAY) return { admissionMonth };
  return { admissionMonth, lengthOfStay };
}

// ---------- the record ----------

type MoneyKey = "unitRate" | "grossAmount" | "discount" | "tax" | "netAmount";
const MONEY_KEYS: readonly MoneyKey[] = ["unitRate", "grossAmount", "discount", "tax", "netAmount"];

/** One stored line, with only the values that parse strictly and fit their field (BR5.8). */
function recordLineOf(line: LineView, index: number, admissionMs: number | undefined) {
  const described =
    line.standardDescription !== undefined && line.matchStatus !== "unmatched"
      ? line.standardDescription
      : `Unmatched ${line.category} line`;
  const built: Record<string, unknown> = {
    lineRef: `L${index + 1}`,
    description: described,
    category: line.category,
    ...(line.lineKind === undefined ? {} : { lineKind: line.lineKind }),
    dayOfStay: dayOfStayOf(admissionMs, line.serviceDate?.value),
  };
  const quantity = strictQuantity(line.quantity?.value);
  if (quantity !== undefined && RecordLine.shape.quantity.safeParse(quantity).success) {
    built.quantity = quantity;
  }
  for (const key of MONEY_KEYS) {
    const paise = strictPaise(line[key]?.value);
    if (paise !== undefined && RecordLine.shape[key].safeParse(paise).success) built[key] = paise;
  }
  return built;
}

/** The first names, without duplicates, at most 10 (BR5.14). */
function namesOf(names: readonly string[]): string[] {
  return [...new Set(names)].slice(0, MAX_CLINICAL_TERMS);
}

/** A group key: lower-cased with spaces collapsed, or `(not recorded)` (BR7.2). */
export function groupKeyOf(value: string | undefined): string {
  const key = value?.toLowerCase().replace(/\s+/g, " ").trim();
  return key ? key : NOT_RECORDED;
}

/**
 * The record's group rows (NFR Design R-03, R-04, R-14; Q4 A): one per finding, per unique
 * procedure (or `(not recorded)`) and per unique check ID. `recordFirst` marks the row of the
 * finding with the lowest numeric index for each (procedure, check ID), so `F2` comes before `F10`.
 */
export function groupRowsOf(record: StoredCaseRecord): GroupRow[] {
  const procedures =
    record.procedures.length > 0 ? [...new Set(record.procedures)] : [NOT_RECORDED];
  const findings = [...record.findings].sort(
    (a, b) => Number(a.findingRef.slice(1)) - Number(b.findingRef.slice(1)),
  );
  const hospitalKey = groupKeyOf(record.hospital);
  const cityKey = groupKeyOf(record.city);
  const seen = new Set<string>();
  const rows: GroupRow[] = [];
  for (const finding of findings) {
    for (const procedure of procedures) {
      for (const checkId of [...new Set(finding.checkIds)]) {
        const pair = JSON.stringify([procedure, checkId]);
        rows.push({
          recordId: record.recordId,
          findingRef: finding.findingRef,
          procedure,
          checkId,
          hospitalKey,
          cityKey,
          deleteBy: record.deleteBy,
          ...(finding.rating === undefined ? {} : { rating: finding.rating }),
          ...(finding.ratingReason === undefined ? {} : { reason: finding.ratingReason }),
          recordFirst: !seen.has(pair),
        });
        seen.add(pair);
      }
    }
  }
  return rows;
}

/**
 * Builds and checks one record (W5 steps 1 to 3). Answers `VALIDATION_FAILED` when the result does
 * not pass the strict record schema, including the 64 KB limit; the caller logs `schema-failed`.
 */
export function buildRecord(input: RecordBuildInput): Result<BuiltRecord> {
  const { caseExtract } = input;
  const caseView = caseExtract.case;
  const storedHour = storedHourOf(input.nowMs);
  const admissionMs = strictDate(caseView.admissionDate?.value);

  const lines = caseExtract.lines.map((line, index) => recordLineOf(line, index, admissionMs));
  const refOfLine = new Map(caseExtract.lines.map((line, index) => [line.lineId, `L${index + 1}`]));
  const ratingOf = new Map(input.ratings.map((r) => [r.findingId, r]));

  // Ratings whose finding is not in the extract are dropped by building from the findings (BR5.12).
  const findings = input.findings.map((finding, index): RecordFinding => {
    const rating = ratingOf.get(finding.findingId);
    const lineRefs = [
      ...new Set(finding.lineIds.flatMap((id) => (refOfLine.has(id) ? [refOfLine.get(id)!] : []))),
    ];
    return {
      findingRef: `F${index + 1}`,
      checkIds: [...finding.checkIds],
      category: finding.category,
      findingClass: finding.findingClass,
      confidence: finding.confidence,
      affectedAmount: finding.affectedAmount,
      route: finding.route,
      lineRefs,
      ...(rating === undefined ? {} : { rating: rating.rating }),
      ...(rating?.fixedReason === undefined ? {} : { ratingReason: rating.fixedReason }),
    };
  });

  const hospital = scrubPlace(caseView.hospitalName?.value, HOSPITAL_LIMIT);
  const city = scrubPlace(caseView.hospitalCity?.value, CITY_LIMIT);
  const summary = caseExtract.clinicalSummary;
  const candidate = {
    recordId: input.recordId,
    schemaVersion: 1,
    storedHour: new Date(storedHour).toISOString(),
    deleteBy: new Date(deleteByOf(storedHour)).toISOString(),
    ...(hospital === undefined ? {} : { hospital }),
    ...(city === undefined ? {} : { city }),
    ...(caseView.patientAgeBand !== undefined && isAgeBand(caseView.patientAgeBand)
      ? { ageBand: caseView.patientAgeBand }
      : {}),
    ...(caseView.patientGender === undefined ? {} : { gender: caseView.patientGender }),
    ...stayOf(caseView),
    procedures: namesOf(summary.procedures),
    diagnoses: namesOf(summary.diagnoses),
    proceduresNotOnList: summary.proceduresNotOnList,
    diagnosesNotOnList: summary.diagnosesNotOnList,
    ...(input.planAnswer === undefined ? {} : { planAnswer: input.planAnswer }),
    lines,
    findings,
  };

  const checked = StoredCaseRecord.safeParse(candidate);
  if (!checked.success) {
    return fail("VALIDATION_FAILED", "the built record does not pass its schema");
  }
  return ok({ record: checked.data, groups: groupRowsOf(checked.data) });
}
