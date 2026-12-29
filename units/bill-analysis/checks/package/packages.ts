import "server-only";
import type { BillLine, PackageTerms } from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import { requireBills } from "@/units/bill-analysis/checks/common";
import {
  abs,
  big,
  maxBig,
  thousandths,
  times,
  ZERO,
  type CheckContext,
  type OutcomeBuilder,
} from "@/units/bill-analysis/checks/context";
import { bedDayLines } from "@/units/bill-analysis/checks/stay/stay";
import { containsPhrase } from "@/units/bill-analysis/parse/normalise";

/*
 * The package checks (functional-spec.md section 10.5; BR13.1 to BR13.5; ADR-011). The only
 * reference a package result gives is the hospital's own package terms (BR6.12). Every
 * combination of package line and package document has a defined outcome (BR13.3):
 *
 * | Package line | Letter, estimate or package price | Outcome                                    |
 * |--------------|-----------------------------------|--------------------------------------------|
 * | yes          | yes                               | PKG-01; PKG-02 and PKG-03 when stated      |
 * | yes          | no                                | could not run, missing package-letter-or-estimate |
 * | no           | yes                               | could not run, missing package-charge-on-bill |
 * | no           | no                                | no finding, note `no-package`              |
 */

/** The package lines of the checked bills. */
const packageLines = (context: CheckContext) =>
  context.checkedCharges().filter((l) => l.category === "Package");

/**
 * The package terms to judge with, after BR13.3: the lines and terms when both exist, otherwise
 * the combination's outcome is recorded and nothing is returned.
 */
function combination(
  context: CheckContext,
  out: OutcomeBuilder,
): { lines: BillLine[]; terms: PackageTerms } | undefined {
  if (!requireBills(context, out)) return undefined;
  const lines = packageLines(context);
  const terms = context.model.packageTerms;
  if (lines.length > 0 && terms) return { lines, terms };
  if (lines.length > 0) out.cannot("missing-document", "package-letter-or-estimate");
  else if (terms) out.cannot("missing-data", "package-charge-on-bill");
  else out.note = "no-package";
  return undefined;
}

const reference = (value: bigint) =>
  ({ list: "package-terms", version: "as-printed", value: Number(value) }) as const;

/**
 * PKG-01: against a stated fixed price, a billed package price that differs by more than the
 * calculation tolerance is a Likely error (High); against a non-binding estimate, a billed price
 * above the estimate's upper figure is Worth asking (Medium), and within it there is no finding
 * (BR13.1, BR13.2; Q7 A). Billed is the sum of the package lines' net amounts.
 */
export const pkg01: CheckFn = (context, out) => {
  const both = combination(context, out);
  if (!both) return;
  const { lines, terms } = both;
  if (terms.priceKind === "not-stated") {
    out.cannot("missing-data", "package-price");
    return;
  }
  const fixed = terms.priceKind === "fixed";
  const priceRead = fixed ? terms.packagePrice : (terms.priceHigh ?? terms.packagePrice);
  if (!priceRead) {
    out.cannot("missing-data", "package-price");
    return;
  }
  const state = context.uses([
    [priceRead, "money"],
    ...lines.map((l) => [l.netAmount, "money"] as const),
  ]);
  if (state === "absent") return;
  if (state === "unparsed") {
    out.wait();
    return;
  }
  const billed = lines.reduce((s, l) => s + big(l.netAmount.value!), ZERO);
  const price = big(priceRead.value!);
  const tolerance = context.calculationTolerance;
  const differs = fixed ? abs(billed - price) > tolerance : billed - price > tolerance;
  if (!differs) return;
  if (state === "to-confirm") {
    out.wait();
    return;
  }
  out.add({
    key: lines.map((l) => l.lineKey),
    suggestedClass: fixed ? "likely-error" : "worth-asking",
    confidence: fixed ? "high" : "medium",
    lines,
    documents: [terms.sourceFileId],
    billed,
    expected: price,
    affected: maxBig(billed - price, ZERO),
    reference: reference(price),
    facts: { priceKind: terms.priceKind, termsSource: terms.sourceDocument },
  });
};

/**
 * PKG-02 (shadow): an itemised line for something the package terms list as included is Worth
 * asking, naming the line and the inclusion; with no inclusions stated it could not run, naming
 * the package letter (BR13.4).
 */
export const pkg02: CheckFn = (context, out) => {
  const both = combination(context, out);
  if (!both) return;
  const inclusions = both.terms.inclusions
    .flatMap((i) => (i.value !== undefined ? [context.normalise(i.value)] : []))
    .filter((i) => i.length > 0);
  if (inclusions.length === 0) {
    out.cannot("missing-document", "package-letter");
    return;
  }
  for (const line of context.checkedCharges()) {
    if (line.category === "Package") continue;
    const entry = context.entryOf(line);
    const names = [context.descriptionOf(line), entry ? context.normalise(entry.name) : ""].filter(
      (n) => n.length > 0,
    );
    const index = inclusions.findIndex((inc) =>
      names.some((n) => containsPhrase(n, inc) || containsPhrase(inc, n)),
    );
    if (index < 0) continue;
    if (context.descriptionLow(line)) {
      out.wait();
      continue;
    }
    out.add({
      key: [line.lineKey, String(index)],
      suggestedClass: "worth-asking",
      confidence: "medium",
      lines: [line],
      documents: [both.terms.sourceFileId],
      affected: big(Math.max(0, line.netAmount.value ?? 0)),
      reference: { list: "package-terms", version: "as-printed" },
      facts: { inclusionIndex: index + 1 },
    });
  }
};

/**
 * PKG-03 (shadow): room days billed beyond the package days are Worth asking, with the package
 * days, the days of stay and the convention (BR13.5). The affected amount is the extra days times
 * the lowest daily room rate billed.
 */
export const pkg03: CheckFn = (context, out) => {
  const both = combination(context, out);
  if (!both) return;
  const days = both.terms.packageDays;
  if (!days) {
    out.cannot("missing-data", "package-days");
    return;
  }
  const stay = context.stay();
  if (stay.state === "to-confirm") {
    out.wait();
    return;
  }
  if (stay.state === "missing") {
    out.cannot("missing-data", stay.missingInput);
    return;
  }
  const state = context.uses([[days, "quantity"]]);
  if (state === "unparsed") {
    out.wait();
    return;
  }
  const packageDays = thousandths(days.value!);
  const stayDays = BigInt(stay.days * 1000);
  if (stayDays <= packageDays) return;
  const beds = bedDayLines(context, context.checkedCharges());
  if (beds.length === 0) return;
  if (state === "to-confirm") {
    out.wait();
    return;
  }
  const rates = beds.flatMap((l) =>
    l.unitRate?.value !== undefined ? [big(l.unitRate.value)] : [],
  );
  const lowest = rates.reduce<bigint | undefined>(
    (m, r) => (m === undefined || r < m ? r : m),
    undefined,
  );
  const extra = Number(stayDays - packageDays) / 1000;
  out.add({
    key: beds.map((l) => l.lineKey),
    suggestedClass: "worth-asking",
    confidence: "medium",
    lines: beds,
    // Every bed line's rate chose which lines with no unit count as bed days (CN-FU7 review).
    reads: context.checkedCharges().filter((l) => context.isBedLine(l)),
    documents: [both.terms.sourceFileId],
    affected: lowest === undefined ? ZERO : times(extra, lowest),
    reference: { list: "package-terms", version: "as-printed" },
    facts: {
      packageDays: days.value!,
      daysOfStay: stay.days,
      convention: context.settings.dayConvention,
    },
  });
};
