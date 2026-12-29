import "server-only";
import type {
  BillDocument,
  BillLine,
  PaymentReceipt,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import { requireBills, requirePrimary } from "@/units/bill-analysis/checks/common";
import {
  abs,
  big,
  byText,
  ZERO,
  times,
  listFact,
  type CheckContext,
  type OutcomeBuilder,
} from "@/units/bill-analysis/checks/context";
import { roundDiv } from "@/units/bill-analysis/builder/consistency";
import { billTotalOf, grossOf, roundOffOf } from "@/units/bill-analysis/builder/totals";
import type { ValueKind } from "@/units/bill-analysis/parse/values";

/*
 * The calculation checks (functional-spec.md section 10.1; BR7.1 to BR7.6): Likely error, High,
 * ask the hospital. A difference counts only above `calculationTolerancePaise` (BR6.8); a
 * comparison on a value still to confirm waits for the family (BR5.1, BR6.5). CAL-02 and CAL-03
 * could not run for a section or bill holding an unread line, whose money is counted under "could
 * not be assessed" instead (BR3.8). The affected amount is the absolute difference (BR6.10).
 */

type Use = readonly [ValueRead<unknown> | undefined, ValueKind];
const money = (v: ValueRead<number> | undefined): Use => [v, "money"];

/** Values that are present and parsed, as big integers (callers check `uses` first). */
const raw = (v: ValueRead<number> | undefined) => big(v!.value!);

/**
 * Judges one comparison (BR6.5, BR6.8): nothing when a value is not printed or the difference is
 * within the tolerance; a wait when it would differ but uses a value still to confirm (or one that
 * did not parse); otherwise `report` is called.
 */
function judge(
  context: CheckContext,
  out: OutcomeBuilder,
  uses: readonly Use[],
  compute: () => { billed: bigint; expected: bigint },
  report: (billed: bigint, expected: bigint) => void,
): "absent" | "judged" {
  const state = context.uses(uses);
  if (state === "absent") return "absent";
  if (state === "unparsed") {
    out.wait();
    return "judged";
  }
  const { billed, expected } = compute();
  if (abs(billed - expected) <= context.calculationTolerance) return "judged";
  if (state === "to-confirm") out.wait();
  else report(billed, expected);
  return "judged";
}

/** CAL-01: quantity x rate against the gross (or net) amount; gross - discount + tax against net (BR7.1). */
export const cal01: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  let judged = 0;
  for (const doc of context.checkedDocs) {
    for (const line of context.chargesOf(doc)) {
      const amount = line.grossAmount ?? (!line.discount && !line.tax ? line.netAmount : undefined);
      const rate = judge(
        context,
        out,
        [[line.quantity, "quantity"], money(line.unitRate), money(amount)],
        () => ({
          billed: raw(amount),
          expected: times(line.quantity!.value!, raw(line.unitRate)),
        }),
        (billed, expected) =>
          out.add({
            key: [line.lineKey, "quantity-times-rate"],
            suggestedClass: "likely-error",
            confidence: "high",
            lines: [line],
            billed,
            expected,
            affected: abs(billed - expected),
            facts: {
              comparison: "quantity-times-rate",
              amountField: line.grossAmount ? "grossAmount" : "netAmount",
            },
          }),
      );
      if (rate === "judged") judged += 1;
      if (line.grossAmount && (line.discount || line.tax)) {
        const uses: Use[] = [money(line.grossAmount), money(line.netAmount)];
        if (line.discount) uses.push(money(line.discount));
        if (line.tax) uses.push(money(line.tax));
        const net = judge(
          context,
          out,
          uses,
          () => ({
            billed: raw(line.netAmount),
            expected:
              raw(line.grossAmount) -
              (line.discount ? raw(line.discount) : ZERO) +
              (line.tax ? raw(line.tax) : ZERO),
          }),
          (billed, expected) =>
            out.add({
              key: [line.lineKey, "gross-discount-tax"],
              suggestedClass: "likely-error",
              confidence: "high",
              lines: [line],
              billed,
              expected,
              affected: abs(billed - expected),
              facts: { comparison: "gross-less-discount-plus-tax" },
            }),
        );
        if (net === "judged") judged += 1;
      }
    }
  }
  if (judged === 0) out.cannot("missing-data", "quantity-and-rate");
};

/** True when the bill cannot be summed: an unread line, or a page that failed (BR3.8, BR6.4). */
function blockedTotals(context: CheckContext, out: OutcomeBuilder, doc: BillDocument): boolean {
  if (context.hasUnreadablePage(doc)) {
    out.cannot("page-unreadable", "bill-page");
    return true;
  }
  return false;
}

const counted = (lines: readonly BillLine[]) => lines.filter((l) => l.lineKind !== "round-off");

/** CAL-02: the lines under each printed section subtotal add up to it (BR7.2). */
export const cal02: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  let subtotals = 0;
  for (const doc of context.checkedDocs) {
    if (doc.totals.sectionSubtotals.length === 0) continue;
    subtotals += doc.totals.sectionSubtotals.length;
    if (blockedTotals(context, out, doc)) continue;
    const lines = counted(context.linesOf(doc));
    const unread = context.unreadOf(doc);
    doc.totals.sectionSubtotals.forEach((subtotal, index) => {
      if (unread.some((u) => u.billSection === subtotal.section)) {
        out.cannot("missing-data", "unread-line"); // BR3.8: its money is "could not be assessed"
        return;
      }
      const under = lines.filter((l) => l.billSection === subtotal.section);
      if (under.length === 0) {
        out.cannot("missing-data", "section-lines");
        return;
      }
      judge(
        context,
        out,
        [money(subtotal.amount), ...under.map((l) => money(l.netAmount))],
        () => ({
          billed: raw(subtotal.amount),
          expected: under.reduce((sum, l) => sum + raw(l.netAmount), ZERO),
        }),
        (billed, expected) =>
          out.add({
            key: [doc.documentKey, "section", String(index), String(subtotal.position.page)],
            suggestedClass: "likely-error",
            confidence: "high",
            lines: under,
            documents: doc.fileIds,
            billed,
            expected,
            affected: abs(billed - expected),
            // A subtotal difference belongs to no one line: it is unallocated (R-11).
            shares: "none",
            facts: { sectionIndex: index + 1, subtotalPage: subtotal.position.page },
          }),
      );
    });
  }
  if (subtotals === 0) out.cannot("missing-data", "section-subtotals");
};

/**
 * CAL-03: the section subtotals (else the line gross or the line net amounts, R-12) plus any
 * round-off add up to the bill total; a bill printing only a net total is compared after its
 * bill-level discounts. Either line basis matching passes; a finding names both differences
 * (BR7.3; Functional Design R-12).
 */
export const cal03: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  let totals = 0;
  for (const doc of context.checkedDocs) {
    const t = doc.totals;
    const target = t.grossTotal ?? t.netTotal;
    if (!target) continue;
    totals += 1;
    if (blockedTotals(context, out, doc)) continue;
    if (context.unreadOf(doc).length > 0) {
      out.cannot("missing-data", "unread-line"); // S13: never also a calculation difference
      continue;
    }
    const lines = context.linesOf(doc);
    const afterDiscount = t.grossTotal === undefined;
    const uses: Use[] = [money(target)];
    if (t.roundOff) uses.push(money(t.roundOff));
    // With no printed round-off, the round-off lines are summed (`roundOffOf`): their amounts are
    // used without being cited (CN-FU7 review).
    const roundOffLines = t.roundOff ? [] : lines.filter((l) => l.lineKind === "round-off");
    uses.push(...roundOffLines.map((l) => money(l.netAmount)));
    if (afterDiscount && t.discounts) uses.push(money(t.discounts));
    const subtotals = t.sectionSubtotals;
    if (subtotals.length > 0) uses.push(...subtotals.map((s) => money(s.amount)));
    else {
      const charged = counted(lines);
      if (charged.length === 0) {
        out.cannot("missing-data", "bill-lines");
        continue;
      }
      for (const l of charged) {
        uses.push(money(l.netAmount));
        if (l.grossAmount) uses.push(money(l.grossAmount));
      }
    }
    const state = context.uses(uses);
    if (state === "absent") continue;
    if (state === "unparsed") {
      out.wait();
      continue;
    }
    const adjust = roundOffOf(t, lines) - (afterDiscount && t.discounts ? raw(t.discounts) : ZERO);
    const billed = raw(target);
    const bases: { name: string; sum: bigint }[] =
      subtotals.length > 0
        ? [{ name: "subtotals", sum: subtotals.reduce((s, x) => s + raw(x.amount), ZERO) }]
        : [
            {
              name: "gross",
              sum: counted(lines).reduce((s, l) => s + big(grossOf(l)!), ZERO),
            },
            { name: "net", sum: counted(lines).reduce((s, l) => s + raw(l.netAmount), ZERO) },
          ];
    const differences = bases.map((b) => abs(b.sum + adjust - billed));
    if (differences.some((d) => d <= context.calculationTolerance)) continue;
    if (state === "to-confirm") {
      out.wait();
      continue;
    }
    // The basis closest to the printed total gives expected, the difference and the amount
    // affected, so the result's fields always agree (BR6.10; R-12 lets either basis be the bill's).
    const closest = differences.reduce((best, d, i) => (d < differences[best] ? i : best), 0);
    const expected = bases[closest].sum + adjust;
    out.add({
      key: [doc.documentKey, "bill-total"],
      suggestedClass: "likely-error",
      confidence: "high",
      lines: subtotals.length > 0 ? [] : counted(lines),
      documents: doc.fileIds,
      billed,
      expected,
      affected: differences[closest],
      // A bill-total difference belongs to no one line: it is unallocated (R-11).
      shares: "none",
      reads: roundOffLines,
      facts: {
        basis: subtotals.length > 0 ? "subtotals" : `lines-${bases[closest].name}`,
        totalField: afterDiscount ? "netTotal" : "grossTotal",
        ...(subtotals.length > 0
          ? {}
          : {
              grossBasisDifference: bases[0].sum + adjust - billed,
              netBasisDifference: bases[1].sum + adjust - billed,
            }),
      },
    });
  }
  if (totals === 0) out.cannot("missing-data", "bill-total");
};

/**
 * CAL-04: a stated discount rate applied to its base (the gross total, as the bill names no other),
 * and the line discounts adding up to the total discount (BR7.4).
 */
export const cal04: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  let discounts = 0;
  let judged = 0;
  for (const doc of context.checkedDocs) {
    const t = doc.totals;
    const lineDiscounts = context.linesOf(doc).filter((l) => l.discount);
    if (!t.discounts && lineDiscounts.length === 0) continue;
    discounts += 1;
    if (t.discounts && t.discountRateStated) {
      if (!t.grossTotal) out.cannot("missing-data", "discount-base");
      else {
        const rate = t.discountRateStated;
        const result = judge(
          context,
          out,
          [money(t.discounts), money(t.grossTotal), [rate, "percent"]],
          () => ({
            billed: raw(t.discounts),
            expected: roundDiv(
              raw(t.grossTotal) * BigInt(Math.round(rate.value! * 100)),
              BigInt(10_000),
            ),
          }),
          (billed, expected) =>
            out.add({
              key: [doc.documentKey, "discount-rate"],
              suggestedClass: "likely-error",
              confidence: "high",
              documents: doc.fileIds,
              billed,
              expected,
              affected: abs(billed - expected),
              facts: { comparison: "stated-rate", discountRate: rate.value!, base: "grossTotal" },
            }),
        );
        if (result === "judged") judged += 1;
      }
    }
    if (t.discounts && lineDiscounts.length > 0) {
      const result = judge(
        context,
        out,
        [money(t.discounts), ...lineDiscounts.map((l) => money(l.discount))],
        () => ({
          billed: raw(t.discounts),
          expected: lineDiscounts.reduce((s, l) => s + raw(l.discount), ZERO),
        }),
        (billed, expected) =>
          out.add({
            key: [doc.documentKey, "line-discounts"],
            suggestedClass: "likely-error",
            confidence: "high",
            lines: lineDiscounts,
            documents: doc.fileIds,
            billed,
            expected,
            affected: abs(billed - expected),
            facts: { comparison: "line-discounts" },
          }),
      );
      if (result === "judged") judged += 1;
    }
  }
  if (discounts === 0) out.cannot("missing-data", "discount");
  else if (judged === 0 && out.results.length === 0 && out.awaiting === 0) {
    out.cannot("missing-data", "discount-rate-or-line-discounts");
  }
};

/** Receipt kinds that are credits; a refund is not (BR7.5). */
const CREDIT_KINDS = new Set(["advance", "deposit", "payment", "unknown"]);

/**
 * CAL-06: every advance, deposit or payment receipt dated on or before the bill date is credited
 * on the primary bill (advances plus amount paid). Receipts are matched to the credited amounts by
 * equal amount first, then in date order; unmatched receipts adding up to more than the tolerance
 * are a Likely error naming each (BR7.5).
 */
export const cal06: CheckFn = (context, out) => {
  const primary = requirePrimary(context, out);
  if (!primary) return;
  const receipts = context.model.paymentReceipts.filter((r) => CREDIT_KINDS.has(r.kind));
  if (receipts.length === 0) {
    out.cannot("missing-document", "payment-receipt");
    return;
  }
  const t = primary.totals;
  const credits = [t.advances, t.amountPaid].filter((v) => v !== undefined);
  const uses: Use[] = [
    ...credits.map(money),
    ...receipts.map((r) => money(r.amount)),
    ...receipts.flatMap((r): Use[] => (r.date ? [[r.date, "date"]] : [])),
  ];
  const state = context.uses(uses);
  if (state === "unparsed") {
    out.wait();
    return;
  }
  if (state === "absent") {
    out.cannot("missing-data", "receipt-amount");
    return;
  }
  const billDate = primary.billDate;
  const dateOf = (r: PaymentReceipt) => r.date?.value ?? "";
  const due = receipts
    .filter((r) => !billDate || !r.date?.value || r.date.value <= billDate)
    .sort((a, b) => byText(dateOf(a), dateOf(b)) || a.position.box.y - b.position.box.y);
  const tolerance = context.calculationTolerance;
  const open = credits.map((c) => raw(c));
  const unmatched: PaymentReceipt[] = [];
  const left: PaymentReceipt[] = [];
  // Equal amounts first.
  for (const receipt of due) {
    const amount = raw(receipt.amount);
    const i = open.findIndex((c) => abs(c - amount) <= tolerance);
    if (i >= 0) open.splice(i, 1);
    else left.push(receipt);
  }
  // Then in date order, against what is left of the credited amounts.
  let remaining = open.reduce((s, c) => s + c, ZERO);
  for (const receipt of left) {
    const amount = raw(receipt.amount);
    if (amount <= remaining + tolerance) remaining -= amount;
    else unmatched.push(receipt);
  }
  const missing = unmatched.reduce((s, r) => s + raw(r.amount), ZERO);
  if (missing <= tolerance) return;
  if (state === "to-confirm") {
    out.wait();
    return;
  }
  const credited = credits.reduce((s, c) => s + raw(c), ZERO);
  out.add({
    key: [
      primary.documentKey,
      "receipts",
      ...unmatched.map((r) => `${r.fileId}:${r.position.page}:${r.position.box.y}`),
    ],
    suggestedClass: "likely-error",
    confidence: "high",
    documents: [...primary.fileIds, ...unmatched.map((r) => r.fileId)],
    billed: credited,
    expected: credited + missing,
    affected: missing,
    reference: { list: "receipt", version: "as-printed", value: Number(missing) },
    facts: {
      unmatchedReceipts: unmatched.length,
      receiptAmounts: listFact(unmatched.map((r) => raw(r.amount))),
      ...(unmatched.some((r) => r.date?.value)
        ? { receiptDates: listFact(unmatched.map((r) => r.date?.value ?? "undated")) }
        : {}),
    },
  });
};

/**
 * CAL-07: the balance due equals the bill total (BR3.6; its discounts are already deducted in it)
 * minus advances, amount paid and any insurer-approved amount printed on the bill (BR7.6).
 */
export const cal07: CheckFn = (context, out) => {
  const primary = requirePrimary(context, out);
  if (!primary) return;
  const t = primary.totals;
  if (!t.patientPayable) {
    out.cannot("missing-data", "balance-due");
    return;
  }
  if (!t.netTotal && !t.grossTotal) {
    out.cannot("missing-data", "bill-total"); // the total cannot be taken from the balance itself
    return;
  }
  const uses: Use[] = [money(t.patientPayable), money(t.netTotal ?? t.grossTotal)];
  if (!t.netTotal) {
    if (t.discounts) uses.push(money(t.discounts));
    if (t.roundOff) uses.push(money(t.roundOff));
  }
  for (const v of [t.advances, t.amountPaid, t.insurerApproved]) if (v) uses.push(money(v));
  judge(
    context,
    out,
    uses,
    () => {
      const total = big(billTotalOf({ ...t, patientPayable: undefined })!);
      const credits = [t.advances, t.amountPaid, t.insurerApproved].reduce(
        (s, v) => s + (v ? raw(v) : ZERO),
        ZERO,
      );
      return { billed: raw(t.patientPayable), expected: total - credits };
    },
    (billed, expected) =>
      out.add({
        key: [primary.documentKey, "balance-due"],
        suggestedClass: "likely-error",
        confidence: "high",
        documents: primary.fileIds,
        billed,
        expected,
        affected: abs(billed - expected),
        facts: { comparison: "balance-due" },
      }),
  );
};
