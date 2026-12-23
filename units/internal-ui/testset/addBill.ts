import { calendarDate } from "@/contracts/shared/library/dates";
import { StaffId } from "@/contracts/shared/library/ids";
import {
  BILL_TYPES,
  CAPTURE_QUALITIES,
  CONSENT_ID_PATTERN,
  CONSENT_KIND,
  COVERAGE_LABEL_FIELDS,
  COVERAGE_LABEL_PATTERN,
  MAX_SYNTHETIC_SET_BILLS,
  qualityFitsFormat,
  REFERENCE_CODE_PATTERN,
  SHA256_PATTERN,
  SYNTHETIC_BILL_FIELDS,
  SYNTHETIC_MANIFEST_FIELDS,
  SYNTHETIC_NOTICE,
  SYNTHETIC_SET_FIELDS,
  TEST_BILL_FORMATS,
  TEST_BILL_ID_PATTERN,
  VERSION_LABEL_PATTERN,
  type BillType,
  type CaptureQuality,
  type TestBillFormat,
} from "@/contracts/shared/testSet/testSet";
import type { TextKey } from "@/text/catalogue";

/*
 * The browser checks of "Add a bill" and the redaction's coverage (internal-ui W11 step 1, W14;
 * frontend-components section 5; code-generation Steps 32 and 38): the source is chosen; a
 * consented bill has its consent; every coverage label is given and the capture quality fits the
 * format. A synthetic set file is the generator's manifest with one entry per bill. The API stays
 * the authority; these checks only save a round trip. Nothing here is kept in browser storage.
 */

/** The coverage part of a form, as typed. */
export interface CoverageForm {
  readonly documentFormat: TestBillFormat | "";
  readonly captureQuality: CaptureQuality | "";
  readonly indianState: string;
  readonly hospitalType: string;
  readonly procedureType: string;
  readonly billType: BillType | "";
  readonly hasDischargeSummary: "yes" | "no" | "";
}

export const EMPTY_COVERAGE: CoverageForm = Object.freeze({
  documentFormat: "",
  captureQuality: "",
  indianState: "",
  hospitalType: "",
  procedureType: "",
  billType: "",
  hasDischargeSummary: "",
});

/** A checked coverage, as the API takes it. */
export interface Coverage {
  readonly documentFormat: TestBillFormat;
  readonly captureQuality: CaptureQuality;
  readonly indianState: string;
  readonly hospitalType: string;
  readonly procedureType: string;
  readonly billType: BillType;
  readonly hasDischargeSummary: boolean;
}

/** The problem of each field, by field name. */
export type Problems = Readonly<Record<string, TextKey>>;

/** The checked coverage, or the problem of each field. */
export function checkCoverage(form: CoverageForm): {
  readonly coverage?: Coverage;
  readonly problems: Problems;
} {
  const problems: Record<string, TextKey> = {};
  if (!(TEST_BILL_FORMATS as readonly string[]).includes(form.documentFormat)) {
    problems.documentFormat = "internal.add.need-choice";
  }
  if (!(CAPTURE_QUALITIES as readonly string[]).includes(form.captureQuality)) {
    problems.captureQuality = "internal.add.need-choice";
  } else if (
    form.documentFormat !== "" &&
    !qualityFitsFormat(form.documentFormat, form.captureQuality as CaptureQuality)
  ) {
    problems.captureQuality = "internal.add.quality-fit";
  }
  for (const field of COVERAGE_LABEL_FIELDS) {
    if (!COVERAGE_LABEL_PATTERN.test(form[field])) problems[field] = "internal.add.label-format";
  }
  if (!(BILL_TYPES as readonly string[]).includes(form.billType)) {
    problems.billType = "internal.add.need-choice";
  }
  if (form.hasDischargeSummary === "") problems.hasDischargeSummary = "internal.add.need-choice";
  if (Object.keys(problems).length > 0) return { problems };
  return {
    problems,
    coverage: {
      documentFormat: form.documentFormat as TestBillFormat,
      captureQuality: form.captureQuality as CaptureQuality,
      indianState: form.indianState,
      hospitalType: form.hospitalType,
      procedureType: form.procedureType,
      billType: form.billType as BillType,
      hasDischargeSummary: form.hasDischargeSummary === "yes",
    },
  };
}

/** The whole "Add a bill" form, as typed. */
export interface AddForm {
  readonly source: "consented" | "synthetic" | "";
  readonly consent: "new" | "existing";
  readonly existing: string;
  readonly givenOn: string;
  readonly referenceCode: string;
  readonly collectedBy: string;
  readonly testBillId: string;
  readonly fingerprint: string;
  readonly generatorVersion: string;
  readonly coverage: CoverageForm;
}

/** A new form; the collector starts as the person adding the bill. */
export function emptyAddForm(staffId: string): AddForm {
  return {
    source: "",
    consent: "new",
    existing: "",
    givenOn: "",
    referenceCode: "",
    collectedBy: staffId,
    testBillId: "",
    fingerprint: "",
    generatorVersion: "",
    coverage: EMPTY_COVERAGE,
  };
}

/** The `POST test-bills` body of the form, or the problem of each field. */
export function checkAdd(form: AddForm): {
  readonly body?: Readonly<Record<string, unknown>>;
  readonly problems: Problems;
} {
  const problems: Record<string, TextKey> = {};
  const { coverage, problems: coverageProblems } = checkCoverage(form.coverage);
  Object.assign(problems, coverageProblems);
  if (form.source === "") {
    problems.source = "internal.add.need-source";
    return { problems };
  }
  if (form.source === "consented") {
    if (form.consent === "existing") {
      if (!CONSENT_ID_PATTERN.test(form.existing.trim()))
        problems.existing = "internal.add.consent-id";
    } else {
      if (!calendarDate.safeParse(form.givenOn).success) problems.givenOn = "internal.add.date";
      if (!REFERENCE_CODE_PATTERN.test(form.referenceCode.trim())) {
        problems.referenceCode = "internal.add.reference-code";
      }
      if (!StaffId.safeParse(form.collectedBy.trim()).success) {
        problems.collectedBy = "internal.add.staff-id";
      }
    }
    if (Object.keys(problems).length > 0 || !coverage) return { problems };
    const consent =
      form.consent === "existing"
        ? { existing: form.existing.trim() }
        : {
            new: {
              consentKind: CONSENT_KIND,
              givenOn: form.givenOn,
              referenceCode: form.referenceCode.trim(),
              collectedBy: form.collectedBy.trim(),
            },
          };
    return { problems, body: { source: "consented", consent, coverage } };
  }
  if (!TEST_BILL_ID_PATTERN.test(form.testBillId.trim()))
    problems.testBillId = "internal.add.bill-id";
  if (!SHA256_PATTERN.test(form.fingerprint.trim()))
    problems.fingerprint = "internal.add.fingerprint";
  if (!VERSION_LABEL_PATTERN.test(form.generatorVersion.trim())) {
    problems.generatorVersion = "internal.add.version";
  }
  if (Object.keys(problems).length > 0 || !coverage) return { problems };
  return {
    problems,
    body: {
      source: "synthetic",
      testBillId: form.testBillId.trim(),
      coverage,
      answerKey: {
        fingerprint: form.fingerprint.trim(),
        generatorVersion: form.generatorVersion.trim(),
      },
    },
  };
}

/** One bill of a synthetic set file, as `POST test-bills` takes it. */
export interface SyntheticBill {
  readonly testBillId: string;
  readonly body: Readonly<Record<string, unknown>>;
}

/** The largest synthetic set file the page reads: 4 MiB. */
export const MAX_SET_FILE_BYTES = 4_194_304;

const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
const exactly = (v: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(v).length === fields.length && fields.every((f) => f in v);

/**
 * Reads a synthetic set file: `{ manifest: { schemaVersion: 1, notice, testBillIds }, bills }`, the
 * shape of `registerSyntheticSet` without the caller. The notice must be the synthetic notice and
 * every listed bill must have exactly one entry, or nothing is sent.
 */
export function readSyntheticSet(
  text: string,
):
  | { readonly ok: true; readonly bills: readonly SyntheticBill[] }
  | { readonly ok: false; readonly problem: TextKey } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: "internal.set.not-json" };
  }
  const file = record(raw);
  if (!file || !exactly(file, SYNTHETIC_SET_FIELDS))
    return { ok: false, problem: "internal.set.shape" };
  const manifest = record(file.manifest);
  if (!manifest || !exactly(manifest, SYNTHETIC_MANIFEST_FIELDS) || manifest.schemaVersion !== 1) {
    return { ok: false, problem: "internal.set.shape" };
  }
  if (manifest.notice !== SYNTHETIC_NOTICE) return { ok: false, problem: "internal.set.notice" };
  const listed = manifest.testBillIds;
  if (
    !Array.isArray(listed) ||
    listed.length < 1 ||
    listed.length > MAX_SYNTHETIC_SET_BILLS ||
    !listed.every((id) => typeof id === "string" && TEST_BILL_ID_PATTERN.test(id)) ||
    new Set(listed).size !== listed.length
  ) {
    return { ok: false, problem: "internal.set.ids" };
  }
  if (!Array.isArray(file.bills) || file.bills.length !== listed.length) {
    return { ok: false, problem: "internal.set.entries" };
  }
  const bills: SyntheticBill[] = [];
  const seen = new Set<string>();
  for (const entry of file.bills) {
    const bill = record(entry);
    const answerKey = record(bill?.answerKey);
    if (!bill || !exactly(bill, SYNTHETIC_BILL_FIELDS) || !answerKey) {
      return { ok: false, problem: "internal.set.entries" };
    }
    const id = bill.testBillId;
    if (typeof id !== "string" || !listed.includes(id) || seen.has(id)) {
      return { ok: false, problem: "internal.set.entries" };
    }
    seen.add(id);
    if (
      typeof answerKey.fingerprint !== "string" ||
      !SHA256_PATTERN.test(answerKey.fingerprint) ||
      typeof answerKey.generatorVersion !== "string" ||
      !VERSION_LABEL_PATTERN.test(answerKey.generatorVersion)
    ) {
      return { ok: false, problem: "internal.set.entries" };
    }
    const c = record(bill.coverage) ?? {};
    const checked = checkCoverage({
      documentFormat: (c.documentFormat ?? "") as CoverageForm["documentFormat"],
      captureQuality: (c.captureQuality ?? "") as CoverageForm["captureQuality"],
      indianState: typeof c.indianState === "string" ? c.indianState : "",
      hospitalType: typeof c.hospitalType === "string" ? c.hospitalType : "",
      procedureType: typeof c.procedureType === "string" ? c.procedureType : "",
      billType: (c.billType ?? "") as CoverageForm["billType"],
      hasDischargeSummary:
        c.hasDischargeSummary === true ? "yes" : c.hasDischargeSummary === false ? "no" : "",
    });
    if (!checked.coverage) return { ok: false, problem: "internal.set.coverage" };
    bills.push({
      testBillId: id,
      body: {
        source: "synthetic",
        testBillId: id,
        coverage: checked.coverage,
        answerKey: {
          fingerprint: answerKey.fingerprint,
          generatorVersion: answerKey.generatorVersion,
        },
      },
    });
  }
  return { ok: true, bills };
}
