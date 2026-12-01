import "server-only";
import type { FileId } from "@/contracts/types/ids";
import type { BillLine } from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import { requireBills, requirePrimary } from "@/units/bill-analysis/checks/common";
import {
  abs,
  big,
  byText,
  ZERO,
  listFact,
  type CheckContext,
  type OutcomeBuilder,
  type ResultDraft,
} from "@/units/bill-analysis/checks/context";

/*
 * The document checks, given as guidance from launch (functional-spec.md section 10.6; BR14.1 to
 * BR14.8). Every result is guidance: it names what is missing and the document that would settle
 * it, with no amount affected; DOC-02 is for the family to sort out, the others ask the hospital
 * (BR14.1). DOC-03 and DOC-04 report the identity and date mismatches found when the model was
 * built; the identity comparison itself, the one place a sealed name, age or UHID is opened for
 * DOC-03, is `checks/document/doc03.ts` (BR5.3; security-design.md section 3).
 */

/** A guidance result (BR14.1). */
function guide(
  out: OutcomeBuilder,
  draft: Omit<ResultDraft, "kind" | "suggestedClass" | "confidence" | "affected"> & {
    readonly suggestedClass?: ResultDraft["suggestedClass"];
    readonly confidence?: ResultDraft["confidence"];
  },
): void {
  out.add({
    ...draft,
    kind: "guidance",
    suggestedClass: draft.suggestedClass ?? "explained",
    confidence: draft.confidence ?? "high",
    whoToAsk: draft.whoToAsk ?? "ask-the-hospital",
    affected: ZERO,
  });
}

/**
 * DOC-01: a summary-only bill gives guidance to request the itemised bill; charge lines with no
 * date, with no quantity, and fee lines with no doctor's name each give one guidance result
 * listing those lines (BR14.2).
 */
export const doc01: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  for (const doc of context.checkedDocs) {
    const charges = context.chargesOf(doc);
    if (doc.isSummaryBill || charges.length === 0) {
      guide(out, {
        key: [doc.documentKey, "summary-bill"],
        documents: doc.fileIds,
        settlingDocument: "itemised-bill",
        facts: { missing: "itemised-bill" },
      });
      if (charges.length === 0) continue;
    }
    const omissions: [string, BillLine[]][] = [
      ["service-date", charges.filter((l) => !l.serviceDate)],
      ["quantity", charges.filter((l) => !l.quantity)],
      ["doctor", charges.filter((l) => l.feeType !== undefined && !l.doctor)],
    ];
    for (const [missing, lines] of omissions) {
      if (lines.length === 0) continue;
      guide(out, {
        key: [doc.documentKey, missing],
        lines,
        settlingDocument: "itemised-bill",
        facts: { missing, lines: lines.length },
      });
    }
  }
};

/**
 * DOC-02: a page missing by the page-of-page numbering, or a last page carry-forward that differs
 * from the grand total beyond the tolerance, gives guidance for the family to add the page
 * (BR14.3). A failed or unreadable page still has a result and is not missing.
 */
export const doc02: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  for (const doc of context.checkedDocs) {
    const files = new Set<string>(doc.fileIds);
    const pages = context.pages.filter((p) => files.has(p.fileId));
    const total = pages.reduce((m, p) => Math.max(m, p.pageOfPage?.total ?? 0), 0);
    if (total > 0) {
      const present = new Set(pages.map((p) => p.pageOfPage?.current ?? p.pageNumber));
      const missing: number[] = [];
      for (let page = 1; page <= total && missing.length < 1000; page += 1) {
        if (!present.has(page)) missing.push(page);
      }
      if (missing.length > 0) {
        guide(out, {
          key: [doc.documentKey, "missing-pages", ...missing.map(String)],
          documents: doc.fileIds,
          whoToAsk: "you-can-sort-this-out",
          settlingDocument: "missing-page",
          facts: {
            missingPages: listFact(missing),
            missingPageCount: missing.length,
            pageTotal: total,
          },
        });
      }
    }
    const carries = doc.totals.pageCarryForwards;
    const target = doc.totals.grossTotal ?? doc.totals.netTotal;
    const last = carries.at(-1);
    if (!last || !target) continue;
    const state = context.uses([
      [last, "money"],
      [target, "money"],
    ]);
    if (state === "absent") continue;
    if (state === "unparsed") {
      out.wait();
      continue;
    }
    const difference = abs(big(last.value!) - big(target.value!));
    if (difference <= context.calculationTolerance) continue;
    if (state === "to-confirm") {
      out.wait();
      continue;
    }
    guide(out, {
      key: [doc.documentKey, "carry-forward"],
      documents: doc.fileIds,
      whoToAsk: "you-can-sort-this-out",
      settlingDocument: "missing-page",
      billed: big(target.value!),
      expected: big(last.value!),
      facts: { comparison: "page-carry-forward" },
    });
  }
};

/** One guidance result per unresolved mismatch issue of a kind (BR14.4). */
function mismatches(
  context: CheckContext,
  out: OutcomeBuilder,
  kind: "identity-mismatch" | "date-mismatch",
): void {
  const issues = context.model.consistencyIssues
    .filter((i) => i.kind === kind && !i.resolved)
    .sort((a, b) => byText(a.issueId, b.issueId));
  for (const issue of issues) {
    guide(out, {
      key: [issue.issueId],
      suggestedClass: "worth-asking",
      confidence: "medium",
      documents: issue.fileIds as FileId[],
      settlingDocument: "correct-document",
      facts: { field: issue.fields[0] ?? "unknown", documents: issue.fileIds.length },
    });
  }
}

/**
 * DOC-03: patient name, age, gender or UHID differing between documents (BR5.3, BR14.4). With no
 * discharge summary and only one bill there is nothing to compare: could not run.
 */
export const doc03: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  if (!context.model.clinicalSummary && context.model.billDocuments.length <= 1) {
    out.cannot("missing-document", "discharge-summary");
    return;
  }
  mismatches(context, out, "identity-mismatch");
};

/** DOC-04: admission or discharge dates differing between the bill and the summary (BR5.4, BR14.4). */
export const doc04: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  if (!context.model.clinicalSummary) {
    out.cannot("missing-document", "discharge-summary");
    return;
  }
  mismatches(context, out, "date-mismatch");
};

/** DOC-05: an implant billed with no implant invoice or sticker asks for the invoice (BR14.5). */
export const doc05: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  const implants = context.checkedCharges().filter((l) => l.category === "Implants & Devices");
  if (implants.length === 0) {
    out.note = "no-lines";
    return;
  }
  if (context.model.implantEvidence.length > 0) return;
  guide(out, {
    key: ["implant-invoice", ...implants.map((l) => l.lineKey)],
    lines: implants,
    settlingDocument: "implant-invoice",
    facts: { missing: "implant-invoice-or-sticker", lines: implants.length },
  });
};

/** DOC-06: drug lines missing their batch, MRP or quantity, one result per omission (BR14.6). */
export const doc06: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  const drugs = context.checkedCharges().filter((l) => l.category === "Pharmacy (drugs)");
  if (drugs.length === 0) {
    out.note = "no-lines";
    return;
  }
  const omissions: [string, BillLine[]][] = [
    ["batch", drugs.filter((l) => !l.batch)],
    ["mrp", drugs.filter((l) => !l.mrp)],
    ["quantity", drugs.filter((l) => !l.quantity)],
  ];
  for (const [missing, lines] of omissions) {
    if (lines.length === 0) continue;
    guide(out, {
      key: ["pharmacy-detail", missing],
      lines,
      settlingDocument: "pharmacy-bill",
      facts: { missing, lines: lines.length },
    });
  }
};

/**
 * DOC-07: a discharge summary missing its diagnosis, procedures, dates or signatures gives
 * guidance naming each; signatures a reader cannot report are marked "not checked", never missing
 * (BR14.7).
 */
export const doc07: CheckFn = (context, out) => {
  const summary = context.model.clinicalSummary;
  if (!summary) {
    out.cannot("missing-document", "discharge-summary");
    return;
  }
  const signatures =
    summary.signaturesPresent === "not-reported"
      ? "not-checked"
      : summary.signaturesPresent === "yes"
        ? "present"
        : "missing";
  const missing: string[] = [];
  if (!summary.diagnosis.some((d) => d.value !== undefined)) missing.push("diagnosis");
  if (!summary.procedures.some((p) => p.value !== undefined)) missing.push("procedures");
  if (summary.admissionDate?.value === undefined) missing.push("admission-date");
  if (summary.dischargeDate?.value === undefined) missing.push("discharge-date");
  if (summary.signaturesPresent === "no") missing.push("signatures");
  for (const item of missing) {
    guide(out, {
      key: [summary.sourceFileId, item],
      documents: [summary.sourceFileId],
      settlingDocument: "discharge-summary",
      facts: { missing: item, signatures },
    });
  }
  if (missing.length === 0 && signatures === "not-checked") out.note = "signatures-not-checked";
};

/** Receipt kinds that pay towards the bill; a refund does not (BR14.8). */
const PAID_KINDS = new Set(["advance", "deposit", "payment"]);

/**
 * DOC-08: receipts that do not add up to the advances and amount paid on the primary bill, beyond
 * the tolerance, give guidance naming the receipts; an amount paid with no receipt uploaded asks
 * for the payment receipts (BR14.8).
 */
export const doc08: CheckFn = (context, out) => {
  const receipts = context.model.paymentReceipts.filter((r) => PAID_KINDS.has(r.kind));
  const t = context.primary?.totals;
  const credited = [t?.advances, t?.amountPaid].filter((v) => v !== undefined);
  if (receipts.length === 0 && credited.length === 0) {
    out.note = "no-payments";
    return;
  }
  const primary = requirePrimary(context, out);
  if (!primary) return;
  if (receipts.length === 0) {
    const paid = primary.totals.amountPaid ?? primary.totals.advances;
    if (paid?.value === undefined || paid.value <= 0) return;
    guide(out, {
      key: [primary.documentKey, "no-receipt"],
      suggestedClass: "worth-asking",
      confidence: "medium",
      documents: primary.fileIds,
      settlingDocument: "payment-receipt",
      facts: { missing: "payment-receipt" },
    });
    return;
  }
  const state = context.uses([
    ...credited.map((v) => [v, "money"] as const),
    ...receipts.map((r) => [r.amount, "money"] as const),
  ]);
  if (state === "absent") return;
  if (state === "unparsed") {
    out.wait();
    return;
  }
  const paid = receipts.reduce((s, r) => s + big(r.amount.value!), ZERO);
  const onBill = credited.reduce((s, v) => s + big(v!.value!), ZERO);
  if (abs(paid - onBill) <= context.calculationTolerance) return;
  if (state === "to-confirm") {
    out.wait();
    return;
  }
  guide(out, {
    key: [
      primary.documentKey,
      "receipts",
      ...receipts.map((r) => `${r.fileId}:${r.position.page}:${r.position.box.y}`),
    ],
    suggestedClass: "worth-asking",
    confidence: "medium",
    documents: [...primary.fileIds, ...receipts.map((r) => r.fileId)],
    settlingDocument: "payment-receipt",
    billed: onBill,
    expected: paid,
    reference: { list: "receipt", version: "as-printed", value: Number(paid) },
    facts: { receipts: receipts.length, comparison: "receipts-and-credits" },
  });
};
