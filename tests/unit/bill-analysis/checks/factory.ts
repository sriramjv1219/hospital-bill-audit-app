// Builds synthetic bill models in memory for the check tests, and runs the checks on them. Every
// bill, amount and date here is invented for software tests; no real or redacted bill is used.
// Money is in whole paise; a value can be marked low (below its confidence line) or unparsed.
import type { BillDocumentId, CheckId, FileId } from "@/contracts/types/ids";
import type { CheckSetting, RuleSnapshot } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import type {
  BillDocument,
  BillLine,
  BillModel,
  BillTotals,
  CaseField,
  Category,
  ClinicalSummary,
  ConsistencyIssueRecord,
  ImplantEvidence,
  PackageTerms,
  PaymentReceipt,
  UnreadLineRecord,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { CheckOutcomeRecord } from "@/units/bill-analysis/model/checks";
import { readSnapshotContent } from "@/units/bill-analysis/model/snapshotContent";
import type { CheckCode } from "@/units/bill-analysis/checks/checkIds";
import { checkIdOf } from "@/units/bill-analysis/checks/checkIds";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import type { PageFact } from "@/units/bill-analysis/checks/context";
import { checkInputOf, runAllChecks } from "@/units/bill-analysis/checks/runner";
import { CHECKS } from "@/units/bill-analysis/checks/registry";

/** A value: settled, or low (confidence 0.5), or printed but not parsed. */
export type Val<T> = T | { low: T } | { unparsed: string };

function read<T>(v: Val<T> | undefined): ValueRead<T> | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "object" && v !== null && "low" in v) {
    return { value: v.low, printed: String(v.low), confidence: 0.5, confirmed: false };
  }
  if (typeof v === "object" && v !== null && "unparsed" in v) {
    return { printed: v.unparsed, confidence: 0.5, confirmed: false };
  }
  return { value: v as T, printed: String(v), confidence: 0.95, confirmed: false };
}

/** One synthetic line. */
export interface LineSpec {
  readonly description?: string;
  readonly category?: Category;
  readonly entry?: string;
  readonly kind?: BillLine["lineKind"];
  readonly date?: Val<string>;
  readonly time?: Val<string>;
  readonly qty?: Val<number>;
  readonly unit?: string;
  readonly rate?: Val<number>;
  readonly gross?: Val<number>;
  readonly discount?: Val<number>;
  readonly tax?: Val<number>;
  readonly net: Val<number>;
  readonly mrp?: Val<number>;
  readonly section?: string;
  readonly code?: string;
  readonly doctor?: string;
  readonly feeType?: BillLine["feeType"];
  readonly roomCategory?: string;
  readonly drug?: BillLine["drugIdentity"];
  readonly implant?: BillLine["implantDetails"];
  readonly batch?: string;
  readonly lowDescription?: boolean;
}

/** One synthetic bill document. */
export interface DocSpec {
  readonly role?: BillDocument["role"];
  readonly type?: string;
  readonly key?: string;
  readonly checked?: boolean;
  readonly inCaseTotal?: boolean;
  readonly summary?: boolean;
  readonly billDate?: string;
  readonly billNumber?: string;
  readonly lines?: readonly LineSpec[];
  readonly totals?: Partial<
    Record<
      Exclude<keyof BillTotals, "sectionSubtotals" | "pageCarryForwards" | "discountRateStated">,
      Val<number>
    >
  > & {
    readonly subtotals?: readonly { section: string; amount: Val<number> }[];
    readonly carryForwards?: readonly Val<number>[];
    readonly discountRate?: Val<number>;
  };
  readonly unread?: readonly Partial<UnreadLineRecord>[];
}

/** A synthetic case. */
export interface CaseSpec {
  readonly admissionDate?: Val<string>;
  readonly dischargeDate?: Val<string>;
  readonly admissionTime?: Val<string>;
  readonly dischargeTime?: Val<string>;
  readonly billStage?: BillModel["case"]["billStage"];
  readonly patientGender?: BillModel["case"]["patientGender"];
  readonly patientAgeBand?: string;
}

/** A synthetic session's model. */
export interface ModelSpec {
  readonly case?: CaseSpec;
  readonly docs: readonly DocSpec[];
  readonly receipts?: readonly {
    amount: Val<number>;
    date?: Val<string>;
    kind?: PaymentReceipt["kind"];
  }[];
  readonly summary?: Partial<Omit<ClinicalSummary, "caseId" | "sourceFileId">> | true;
  readonly terms?: Partial<Omit<PackageTerms, "caseId" | "sourceFileId">> & {
    price?: Val<number>;
    high?: Val<number>;
    days?: Val<number>;
    include?: string[];
    exclude?: string[];
  };
  readonly evidence?: readonly { mrp?: Val<number>; model?: string }[];
  readonly issues?: readonly Omit<ConsistencyIssueRecord, "caseId">[];
}

const box = (row: number) => ({
  page: 1,
  box: { x: 0.05, y: Math.round((0.05 + (row % 40) * 0.02) * 10_000) / 10_000, w: 0.9, h: 0.015 },
});

function caseField(v: Val<string> | undefined): CaseField | undefined {
  const r = read(v);
  if (!r) return undefined;
  return {
    ...(r.value !== undefined ? { value: r.value } : {}),
    confidence: r.confidence,
    source: "read",
    confirmed: false,
  };
}

const textRead = (s: string): ValueRead<string> => ({
  value: s,
  printed: s,
  confidence: 0.95,
  confirmed: false,
});

function fixtureSettings(): BillModel["settings"] {
  const content = readSnapshotContent(FIXTURE_SNAPSHOT);
  if (!content.ok) throw new Error("fixture snapshot unreadable");
  return content.value.settings;
}

/** Builds a synthetic bill model. File IDs and line IDs are fresh; keys are stable per spec. */
export function modelOf(spec: ModelSpec): BillModel {
  const caseId = newId("CaseId");
  const sessionId = newId("SessionId");
  const documents: BillDocument[] = [];
  const lines: BillLine[] = [];
  const unreadLines: UnreadLineRecord[] = [];
  let order = 0;
  spec.docs.forEach((d, di) => {
    const billDocumentId: BillDocumentId = newId("BillDocumentId");
    const fileId: FileId = newId("FileId");
    const t = d.totals ?? {};
    const totals: BillTotals = {
      sectionSubtotals: (t.subtotals ?? []).map((s, i) => ({
        section: s.section,
        amount: read(s.amount)!,
        position: box(100 + i),
      })),
      pageCarryForwards: (t.carryForwards ?? []).map((c) => read(c)!),
      ...(t.discountRate !== undefined ? { discountRateStated: read(t.discountRate)! } : {}),
    };
    for (const field of [
      "grossTotal",
      "discounts",
      "taxes",
      "roundOff",
      "netTotal",
      "advances",
      "insurerApproved",
      "amountPaid",
      "patientPayable",
    ] as const) {
      const value = read(t[field]);
      if (value) (totals as Record<string, unknown>)[field] = value;
    }
    const role = d.role ?? (di === 0 ? "primary-hospital" : "other-bill");
    documents.push({
      billDocumentId,
      caseId,
      documentKey: d.key ?? `doc-${di}`,
      documentType:
        d.type ??
        (role === "interim-hospital"
          ? "interim-bill"
          : role === "pharmacy"
            ? "pharmacy-bill"
            : "final-bill"),
      fileIds: [fileId],
      role,
      isSummaryBill: d.summary ?? false,
      ...(d.billDate ? { billDate: d.billDate } : {}),
      ...(d.billNumber ? { billNumber: d.billNumber } : {}),
      checked: d.checked ?? role !== "interim-hospital",
      inCaseTotal: d.inCaseTotal ?? role !== "interim-hospital",
      unassessedAmount: 0,
      totalBasis: "none",
      totals,
    });
    (d.lines ?? []).forEach((l, li) => {
      const net = read(l.net)!;
      const line: Record<string, unknown> = {
        lineId: newId("LineId"),
        caseId,
        billDocumentId,
        lineKey: `${d.key ?? `doc-${di}`}|p1|${li}`,
        order: order++,
        sourceFileId: fileId,
        sourcePage: 1,
        sourcePosition: box(li),
        lineKind: l.kind ?? (typeof l.net === "number" && l.net < 0 ? "reversal" : "charge"),
        originalDescription: l.description ?? `Synthetic item ${li}`,
        descriptionConfidence: l.lowDescription ? 0.5 : 0.95,
        descriptionConfirmed: false,
        matchStatus: l.entry ? "name" : "unmatched",
        category: l.category ?? "Other",
        netAmount: net,
        confidence: 0.95,
        toConfirm: false,
        confirmed: false,
        correctedByUser: false,
      };
      const set = (field: string, value: unknown) => {
        if (value !== undefined) line[field] = value;
      };
      set("catalogueEntryId", l.entry);
      set("serviceDate", read(l.date));
      set("serviceTime", read(l.time));
      set("quantity", read(l.qty));
      set("unit", l.unit);
      set("unitRate", read(l.rate));
      set("grossAmount", read(l.gross));
      set("discount", read(l.discount));
      set("tax", read(l.tax));
      set("mrp", read(l.mrp));
      set("billSection", l.section);
      set("hospitalCode", l.code);
      set("doctor", l.doctor);
      set("feeType", l.feeType);
      set("roomCategory", l.roomCategory);
      set("drugIdentity", l.drug);
      set("implantDetails", l.implant);
      set("batch", l.batch);
      lines.push(line as unknown as BillLine);
    });
    (d.unread ?? []).forEach((u, ui) => {
      unreadLines.push({
        fileId,
        billDocumentId,
        sourcePage: 1,
        position: box(200 + ui),
        reason: "non-latin-script",
        ...u,
      } as UnreadLineRecord);
    });
  });
  const c = spec.case ?? {};
  const fields: Record<string, CaseField | undefined> = {
    admissionDate: caseField(c.admissionDate),
    dischargeDate: caseField(c.dischargeDate),
    admissionTime: caseField(c.admissionTime),
    dischargeTime: caseField(c.dischargeTime),
  };
  const caseRecord: Record<string, unknown> = {
    caseId,
    sessionId,
    detailsConfirmed: false,
    billStageMismatch: false,
    unassessedAmount: 0,
    ruleLibraryVersion: "fixture-1",
    referenceDataVersions: {},
    builtAt: "2026-11-30T12:00:00Z",
  };
  for (const [k, v] of Object.entries(fields)) if (v) caseRecord[k] = v;
  if (c.billStage) caseRecord.billStage = c.billStage;
  if (c.patientGender) caseRecord.patientGender = c.patientGender;
  if (c.patientAgeBand) caseRecord.patientAgeBand = c.patientAgeBand;

  const summaryFile = newId("FileId");
  const summary: ClinicalSummary | undefined =
    spec.summary === undefined
      ? undefined
      : {
          caseId,
          sourceFileId: summaryFile,
          diagnosis: [textRead("Synthetic diagnosis")],
          procedures: [textRead("Synthetic procedure")],
          procedureDates: [],
          icuPeriods: [],
          wardPeriods: [],
          implantsUsed: [],
          dischargeMedicines: [],
          admissionDate: textRead("2026-11-01"),
          dischargeDate: textRead("2026-11-04"),
          doctorsNamed: [],
          notedInvestigations: [],
          signaturesPresent: "yes",
          ...(spec.summary === true ? {} : spec.summary),
        };
  const t = spec.terms;
  const terms: PackageTerms | undefined = t
    ? {
        caseId,
        sourceDocument: t.sourceDocument ?? "package-letter",
        sourceFileId: newId("FileId"),
        priceKind: t.priceKind ?? "fixed",
        ...(t.price !== undefined ? { packagePrice: read(t.price)! } : {}),
        ...(t.high !== undefined ? { priceHigh: read(t.high)! } : {}),
        ...(t.days !== undefined ? { packageDays: read(t.days)! } : {}),
        inclusions: (t.include ?? []).map(textRead),
        exclusions: (t.exclude ?? []).map(textRead),
      }
    : undefined;
  const receipts: PaymentReceipt[] = (spec.receipts ?? []).map((r, i) => ({
    caseId,
    fileId: newId("FileId"),
    position: box(300 + i),
    amount: read(r.amount)!,
    ...(r.date !== undefined ? { date: read(r.date)! } : {}),
    kind: r.kind ?? "advance",
  }));
  const evidence: ImplantEvidence[] = (spec.evidence ?? []).map((e, i) => ({
    caseId,
    fileId: newId("FileId"),
    position: box(400 + i),
    kind: "invoice",
    ...(e.mrp !== undefined ? { mrp: read(e.mrp)! } : {}),
    ...(e.model ? { model: textRead(e.model) } : {}),
  }));
  return {
    schemaVersion: 1,
    kind: "bill-model",
    case: caseRecord as BillModel["case"],
    billDocuments: documents,
    lines,
    unreadLines,
    paymentReceipts: receipts,
    ...(summary ? { clinicalSummary: summary } : {}),
    ...(terms ? { packageTerms: terms } : {}),
    implantEvidence: evidence,
    consistencyIssues: (spec.issues ?? []).map((i) => ({ ...i, caseId })),
    lineCorrections: [],
    settings: fixtureSettings(),
  };
}

/** A copy of a snapshot, changed by `change` (tests derive settings and lists this way). */
export function snapshotWith(
  base: RuleSnapshot = FIXTURE_SNAPSHOT,
  change: (s: Record<string, unknown>) => void = () => undefined,
): RuleSnapshot {
  const copy = structuredClone(base) as unknown as Record<string, unknown>;
  change(copy);
  return copy as unknown as RuleSnapshot;
}

/** Runs the checks on a model; returns the outcomes by check code. */
export function run(
  model: BillModel,
  options: {
    snapshot?: RuleSnapshot;
    pages?: PageFact[];
    registry?: Record<CheckCode, CheckFn>;
    checks?: CheckSetting[];
  } = {},
): Record<string, CheckOutcomeRecord> & { all: CheckOutcomeRecord[] } {
  const snapshot = options.snapshot ?? FIXTURE_SNAPSHOT;
  const content = readSnapshotContent(snapshot);
  if (!content.ok) throw new Error(content.error.reason);
  const outcomes = runAllChecks(
    checkInputOf(model, content.value, snapshot, options.pages ?? []),
    options.checks ?? snapshot.checks,
    options.registry ?? CHECKS,
  );
  const byCode: Record<string, CheckOutcomeRecord> = {};
  for (const o of outcomes) byCode[o.checkId.slice(4).toUpperCase()] = o;
  return Object.assign(byCode, { all: outcomes });
}

/** One check's outcome on a model (fails the test when the check did not run). */
export function outcomeOf(
  model: BillModel,
  code: CheckCode,
  options: Parameters<typeof run>[1] = {},
): CheckOutcomeRecord {
  const o = run(model, options)[code];
  if (!o) throw new Error(`${code} did not run`);
  return o;
}

/** A short summary of an outcome for assertions: outcome, reason or result count. */
export function summary(o: CheckOutcomeRecord): string {
  if (o.outcome === "could-not-run")
    return `could-not-run:${o.reasonNotRun}${o.missingInput ? `:${o.missingInput}` : ""}`;
  if (o.outcome === "finding") return `finding:${o.results.length}`;
  return "no-finding";
}

/** The check ID of a code. */
export const idOf = (code: CheckCode) => checkIdOf(code) as CheckId;

/** A primary final bill with the given lines and totals. */
export const finalBill = (
  lines: readonly LineSpec[],
  totals: DocSpec["totals"] = {},
  extra: Partial<DocSpec> = {},
): DocSpec => ({
  role: "primary-hospital",
  type: "final-bill",
  key: "final",
  lines,
  totals,
  ...extra,
});

/** A three-night synthetic stay: four calendar days including both ends. */
export const STAY = { admissionDate: "2026-11-01", dischargeDate: "2026-11-04" } as const;
