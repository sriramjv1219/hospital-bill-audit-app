import {
  BILL_TYPES,
  CAPTURE_QUALITIES,
  COVERAGE_LABEL_PATTERN,
  TEST_BILL_FORMATS,
  TEST_BILL_ID_PATTERN,
  TEST_BILL_SOURCES,
  TEST_BILL_STATES,
  type TestBillSource,
  type TestBillState,
} from "@/contracts/shared/testSet/testSet";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * The test-bill rows the test-set pages show (internal-ui W9 to W15; code-generation Steps 31 to
 * 39): read from the C2 answers (`TestBillSummary`), checked field by field, so a malformed row is
 * skipped rather than drawn. Rows carry IDs, source, state and coverage labels only, never content
 * (BR1.6). They live in React state only (NFR8.1).
 */

/** The test-set pages' paths. */
export const TEST_SET = Object.freeze({
  bills: "/internal/test-set/bills",
  labelling: "/internal/test-set/labelling",
  newBill: "/internal/test-set/bills/new",
  withdrawals: "/internal/test-set/withdrawals",
  quarantine: "/internal/test-set/quarantine",
  coverage: "/internal/test-set/coverage",
});

/** The pages of one bill. */
export function billPath(
  testBillId: string,
  part?: "identifier-check" | "label" | "reconcile" | "withdraw",
): string {
  if (!TEST_BILL_ID_PATTERN.test(testBillId)) throw new Error("not a test-bill ID");
  return part ? `${TEST_SET.bills}/${testBillId}/${part}` : `${TEST_SET.bills}/${testBillId}`;
}

/** A quarantined bill's redaction page. */
export function redactionPath(testBillId: string): string {
  if (!TEST_BILL_ID_PATTERN.test(testBillId)) throw new Error("not a test-bill ID");
  return `${TEST_SET.quarantine}/${testBillId}`;
}

/** A bill's coverage labels as the page reads them. */
export interface CoverageView {
  readonly indianState: string;
  readonly hospitalType: string;
  readonly procedureType: string;
  readonly billType: string;
  readonly documentFormat: string;
  readonly captureQuality: string;
  readonly hasDischargeSummary: boolean;
}

/** One test bill. */
export interface BillRow {
  readonly testBillId: string;
  readonly source: TestBillSource;
  readonly state: TestBillState;
  readonly coverage: CoverageView;
  readonly registeredAt: string;
  readonly pages: readonly number[];
  readonly labelling?: { readonly ownSubmitted: boolean; readonly otherSubmitted: boolean };
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
const label = (v: unknown) => typeof v === "string" && COVERAGE_LABEL_PATTERN.test(v);

/** The coverage of a row, or undefined when a label is missing or malformed. */
export function toCoverage(raw: unknown): CoverageView | undefined {
  const c = record(raw);
  if (!label(c.indianState) || !label(c.hospitalType) || !label(c.procedureType)) return undefined;
  if (!oneOf(BILL_TYPES, c.billType) || !oneOf(TEST_BILL_FORMATS, c.documentFormat)) {
    return undefined;
  }
  if (!oneOf(CAPTURE_QUALITIES, c.captureQuality) || typeof c.hasDischargeSummary !== "boolean") {
    return undefined;
  }
  return {
    indianState: c.indianState as string,
    hospitalType: c.hospitalType as string,
    procedureType: c.procedureType as string,
    billType: c.billType,
    documentFormat: c.documentFormat,
    captureQuality: c.captureQuality,
    hasDischargeSummary: c.hasDischargeSummary,
  };
}

/** Page numbers 1 to 60, sorted and once each. */
export function pagesOf(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const pages = raw.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= 60);
  return [...new Set(pages)].sort((a, b) => a - b);
}

/** One row of a list or detail answer, or undefined when it is malformed. */
export function toBillRow(raw: unknown): BillRow | undefined {
  const r = record(raw);
  if (typeof r.testBillId !== "string" || !TEST_BILL_ID_PATTERN.test(r.testBillId)) {
    return undefined;
  }
  if (!oneOf(TEST_BILL_SOURCES, r.source) || !oneOf(TEST_BILL_STATES, r.state)) return undefined;
  const coverage = toCoverage(r.coverage);
  if (!coverage || typeof r.registeredAt !== "string") return undefined;
  const l = record(r.labelling);
  const labelling =
    typeof l.ownSubmitted === "boolean" && typeof l.otherSubmitted === "boolean"
      ? { ownSubmitted: l.ownSubmitted, otherSubmitted: l.otherSubmitted }
      : undefined;
  return {
    testBillId: r.testBillId,
    source: r.source,
    state: r.state,
    coverage,
    registeredAt: r.registeredAt,
    pages: pagesOf(r.pages),
    ...(labelling ? { labelling } : {}),
  };
}

/** The rows of a `GET test-bills` page. */
export function billRowsOf(answer: unknown): BillRow[] {
  const rows = record(answer).rows;
  return Array.isArray(rows)
    ? rows.map(toBillRow).filter((r): r is BillRow => r !== undefined)
    : [];
}

const SOURCE_TEXT: Readonly<Record<TestBillSource, TextKey>> = {
  consented: "internal.source.consented",
  synthetic: "internal.source.synthetic",
  beta: "internal.source.beta",
};

/** The words of a source. */
export function sourceText(source: string): string {
  return oneOf(TEST_BILL_SOURCES, source) ? t(SOURCE_TEXT[source]) : source;
}

/** The coverage of a bill as one line: format, quality, State, hospital, procedure, type. */
export function coverageLine(c: CoverageView): string {
  return tf("internal.coverage.line", {
    format: c.documentFormat,
    quality: c.captureQuality,
    state: c.indianState,
    hospital: c.hospitalType,
    procedure: c.procedureType,
    type: c.billType,
    summary: c.hasDischargeSummary ? t("internal.yes") : t("internal.no"),
  });
}

/** True when the bill takes redacted pages now (test-set-quality `takesPages`). */
export function takesPages(row: Pick<BillRow, "source" | "state">): boolean {
  return (
    (row.source === "consented" && row.state === "awaiting-check") ||
    (row.source === "beta" && row.state === "awaiting-redaction")
  );
}

/** True for a real bill (consented or beta): only these are labelled by people. */
export function isReal(row: Pick<BillRow, "source">): boolean {
  return row.source !== "synthetic";
}

/** The links of a bill page, as its state and the viewer's roles allow. */
export function billLinks(
  row: BillRow,
  roles: readonly StaffRole[],
): { readonly href: string; readonly text: TextKey }[] {
  const ops = roles.includes("ops");
  const links: { href: string; text: TextKey }[] = [];
  if (row.state === "awaiting-check" && row.pages.length > 0) {
    links.push({ href: billPath(row.testBillId, "identifier-check"), text: "internal.bill.check" });
  }
  if (row.state === "in-set" && isReal(row)) {
    links.push({ href: billPath(row.testBillId, "label"), text: "internal.bill.label" });
    links.push({ href: billPath(row.testBillId, "reconcile"), text: "internal.bill.reconcile" });
  }
  if (row.source === "beta" && row.state === "awaiting-redaction" && ops) {
    links.push({ href: redactionPath(row.testBillId), text: "internal.bill.redact" });
  }
  if (ops && row.state !== "withdrawn") {
    links.push({ href: billPath(row.testBillId, "withdraw"), text: "internal.bill.withdraw" });
  }
  return links;
}
