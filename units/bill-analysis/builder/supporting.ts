import "server-only";
import type { CaseId } from "@/contracts/types/ids";
import type { ReadValue } from "@/contracts/types/shapes";
import type {
  ClinicalSummary,
  ImplantEvidence,
  PackageTerms,
  PaymentReceipt,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import type { SupportingType } from "@/units/bill-analysis/builder/documents";
import { cellOf } from "@/units/bill-analysis/builder/lines";
import type { PageInBuild } from "@/units/bill-analysis/builder/pages";
import {
  dateValue,
  moneyValue,
  quantityValue,
  textValue,
  timeValue,
} from "@/units/bill-analysis/parse/values";

/*
 * W2 step 8: supporting records (BR3.3, BR3.12). Payment receipts, the clinical summary, the
 * package terms and implant evidence are built from their own documents only; nothing is inferred
 * from a bill (FR5.4), and package terms are only the hospital's own words (ADR-011).
 */

/** Every readable value of a page that is not sealed: header, totals and summary fields. */
function valuesOf(page: PageInBuild): ReadValue[] {
  const header = page.record.headerFields.filter((v): v is ReadValue => !("sealed" in v));
  return [...header, ...page.record.totals, ...page.record.dischargeSummaryFields];
}

const first = (values: readonly ReadValue[], ...fields: string[]) =>
  values.find((v) => fields.includes(v.field) && v.text.trim().length > 0);
const all = (values: readonly ReadValue[], ...fields: string[]) =>
  values.filter((v) => fields.includes(v.field) && v.text.trim().length > 0);

const RECEIPT_AMOUNT_FIELDS = [
  "amountPaid",
  "amount",
  "receiptAmount",
  "advance",
  "deposit",
  "refund",
];

/** The kind of a receipt, from its printed kind words, else the field its amount was read in. */
function receiptKind(values: readonly ReadValue[], amountField: string): PaymentReceipt["kind"] {
  const words = (first(values, "receiptKind", "receiptType")?.text ?? "").toLowerCase();
  for (const kind of ["refund", "advance", "deposit", "payment"] as const) {
    if (words.includes(kind)) return kind;
  }
  if (amountField === "amountPaid" || amountField === "receiptAmount") return "payment";
  if (amountField === "advance" || amountField === "deposit" || amountField === "refund") {
    return amountField;
  }
  return "unknown";
}

/** One PaymentReceipt per receipt page that prints an amount (CAL-06, DOC-08). */
export function buildReceipts(
  caseId: CaseId,
  pages: readonly PageInBuild[],
  settings: AnalysisSettings,
): PaymentReceipt[] {
  const receipts: PaymentReceipt[] = [];
  for (const page of pages) {
    const values = valuesOf(page);
    const amount = first(values, ...RECEIPT_AMOUNT_FIELDS);
    if (!amount) continue;
    const number = first(values, "receiptNumber");
    const date = first(values, "receiptDate", "date");
    receipts.push({
      caseId,
      fileId: page.record.fileId,
      position: amount.position,
      ...(number ? { receiptNumber: number.text.trim().slice(0, 200) } : {}),
      ...(date ? { date: dateValue(date, settings) } : {}),
      amount: moneyValue(amount, settings, { subtracted: true }),
      kind: receiptKind(values, amount.field),
    });
  }
  return receipts;
}

/** A period "dd/mm/yyyy to dd/mm/yyyy", or from and to fields. */
function periods(values: readonly ReadValue[], prefix: "icu" | "ward", settings: AnalysisSettings) {
  const out: ClinicalSummary["icuPeriods"] = [];
  for (const value of all(values, `${prefix}Period`)) {
    const [from, to] = value.text.replace(/\s+/g, " ").split(/ (?:to|-|till|until) /i);
    out.push({
      from: dateValue({ ...value, text: from }, settings),
      ...(to ? { to: dateValue({ ...value, text: to }, settings) } : {}),
    });
  }
  const from = first(values, `${prefix}From`);
  const to = first(values, `${prefix}To`);
  if (from) {
    out.push({
      from: dateValue(from, settings),
      ...(to ? { to: dateValue(to, settings) } : {}),
    });
  }
  return out;
}

/** Whether the summary is signed, as far as the reader reports it (DOC-07). */
function signatures(values: readonly ReadValue[]): ClinicalSummary["signaturesPresent"] {
  const stated = first(values, "signaturesPresent")?.text.trim().toLowerCase();
  if (stated === "no" || stated === "false" || stated === "absent") return "no";
  if (stated === "yes" || stated === "true" || stated === "present") return "yes";
  return first(values, "signature", "signedBy") ? "yes" : "not-reported";
}

/**
 * The clinical summary from the discharge summary pages (FR5.4): diagnosis, procedures and their
 * dates, ICU and ward periods, implants, condition, medicines, admission and discharge dates and
 * times as the summary prints them, doctors named, investigations mentioned and signatures.
 */
export function buildClinicalSummary(
  caseId: CaseId,
  pages: readonly PageInBuild[],
  settings: AnalysisSettings,
): ClinicalSummary | undefined {
  if (pages.length === 0) return undefined;
  const values = pages.flatMap(valuesOf);
  const text = (...fields: string[]) => all(values, ...fields).map((v) => textValue(v, settings));
  const admission = first(values, "admissionDate");
  const discharge = first(values, "dischargeDate");
  const admissionDate = admission ? dateValue(admission, settings) : undefined;
  const dischargeDate = discharge ? dateValue(discharge, settings) : undefined;
  const admissionTime = first(values, "admissionTime");
  const dischargeTime = first(values, "dischargeTime");
  const named = (...fields: string[]) => [
    ...new Set(all(values, ...fields).map((v) => v.text.trim().slice(0, 200))),
  ];
  const condition = first(values, "conditionAtDischarge", "condition");
  return {
    caseId,
    sourceFileId: pages[0].record.fileId,
    diagnosis: text("diagnosis"),
    procedures: text("procedure", "procedures"),
    procedureDates: all(values, "procedureDate").map((v) => dateValue(v, settings)),
    icuPeriods: periods(values, "icu", settings),
    wardPeriods: periods(values, "ward", settings),
    implantsUsed: text("implant", "implantUsed"),
    ...(condition ? { conditionAtDischarge: textValue(condition, settings) } : {}),
    dischargeMedicines: text("dischargeMedicine", "medicine"),
    ...(admissionDate ? { admissionDate } : {}),
    ...(dischargeDate ? { dischargeDate } : {}),
    ...(admissionTime
      ? { admissionTime: timeValue(admissionTime, admissionDate?.value, settings) }
      : {}),
    ...(dischargeTime
      ? { dischargeTime: timeValue(dischargeTime, dischargeDate?.value, settings) }
      : {}),
    doctorsNamed: named("doctor", "consultant", "signature"),
    notedInvestigations: named("investigation", "investigations"),
    signaturesPresent: signatures(values),
  };
}

const APPROXIMATE =
  /\b(?:approx|approximate|approximately|about|around|tentative|non-binding|non binding)\b/i;
const BETWEEN = /\bbetween\b/i;

/** The package terms from one document's values, with the kind of price stated (BR3.12; Q7 A). */
function packageFrom(
  caseId: CaseId,
  page: PageInBuild,
  values: readonly ReadValue[],
  sourceDocument: PackageTerms["sourceDocument"],
  settings: AnalysisSettings,
): PackageTerms | undefined {
  const name = first(values, "packageName");
  const price = first(values, "packagePrice", "estimateAmount");
  const low = first(values, "estimateFrom", "priceLow");
  const high = first(values, "estimateTo", "priceHigh");
  if (!name && !price && !low && !high) return undefined;
  const wording = [
    first(values, "estimateKind", "priceKind", "packageNote")?.text ?? "",
    price?.text ?? "",
  ].join(" ");
  const priceKind: PackageTerms["priceKind"] =
    low && high
      ? "estimate-range"
      : BETWEEN.test(wording)
        ? "estimate-range"
        : (price || low || high) && APPROXIMATE.test(wording)
          ? "estimate-approximate"
          : price
            ? "fixed"
            : "not-stated";
  const single = price ?? low ?? high;
  const days = first(values, "packageDays");
  return {
    caseId,
    sourceDocument,
    sourceFileId: page.record.fileId,
    ...(name ? { packageName: textValue(name, settings) } : {}),
    priceKind,
    ...(priceKind === "estimate-range" && low
      ? { packagePrice: moneyValue(low, settings) }
      : single
        ? { packagePrice: moneyValue(single, settings) }
        : {}),
    ...(priceKind === "estimate-range" && high ? { priceHigh: moneyValue(high, settings) } : {}),
    ...(days ? { packageDays: quantityValue(days, settings) } : {}),
    inclusions: all(values, "inclusion", "inclusions").map((v) => textValue(v, settings)),
    exclusions: all(values, "exclusion", "exclusions").map((v) => textValue(v, settings)),
  };
}

/**
 * The package terms (BR3.12): a package letter first, then an estimate, then the bill's own
 * package wording; inclusions and exclusions are only the items listed.
 */
export function buildPackageTerms(
  caseId: CaseId,
  supporting: ReadonlyMap<SupportingType, readonly PageInBuild[]>,
  billPages: readonly PageInBuild[],
  settings: AnalysisSettings,
): PackageTerms | undefined {
  const sources: [readonly PageInBuild[], PackageTerms["sourceDocument"]][] = [
    [supporting.get("package-letter") ?? [], "package-letter"],
    [supporting.get("estimate") ?? [], "estimate"],
    [billPages, "bill"],
  ];
  for (const [pages, sourceDocument] of sources) {
    for (const page of pages) {
      const terms = packageFrom(caseId, page, valuesOf(page), sourceDocument, settings);
      if (terms) return terms;
    }
  }
  return undefined;
}

/** Implant evidence from invoice and sticker pages: one per line row, else one per page (BR4.9). */
export function buildImplantEvidence(
  caseId: CaseId,
  supporting: ReadonlyMap<SupportingType, readonly PageInBuild[]>,
  settings: AnalysisSettings,
): ImplantEvidence[] {
  const out: ImplantEvidence[] = [];
  const kinds = [
    ["implant-invoice", "invoice"],
    ["implant-sticker", "sticker"],
  ] as const;
  for (const [type, kind] of kinds) {
    for (const page of supporting.get(type) ?? []) {
      const rows = page.record.lineRows.filter(
        (row) => cellOf(row, "make") || cellOf(row, "model") || cellOf(row, "batch"),
      );
      const items: {
        position: ImplantEvidence["position"];
        get: (f: "make" | "model" | "batch" | "mrp") => ReadValue | undefined;
      }[] =
        rows.length > 0
          ? rows.map((row) => ({ position: row.position, get: (f) => cellOf(row, f) }))
          : [
              {
                position: (valuesOf(page)[0] ?? page.record.lineRows[0])?.position ?? {
                  page: 1,
                  box: { x: 0, y: 0, w: 0, h: 0 },
                },
                get: (f) => first(valuesOf(page), ...(f === "batch" ? ["batch", "lot"] : [f])),
              },
            ];
      for (const item of items) {
        const text = (f: "make" | "model" | "batch"): ValueRead<string> | undefined => {
          const value = item.get(f);
          return value ? textValue(value, settings) : undefined;
        };
        const make = text("make");
        const model = text("model");
        const batch = text("batch");
        const mrp = item.get("mrp");
        out.push({
          caseId,
          fileId: page.record.fileId,
          position: item.position,
          kind,
          ...(make ? { make } : {}),
          ...(model ? { model } : {}),
          ...(batch ? { batch } : {}),
          ...(mrp ? { mrp: moneyValue(mrp, settings) } : {}),
        });
      }
    }
  }
  return out;
}
