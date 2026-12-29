import "server-only";
import type { BillDocument, BillLine } from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import {
  groupBy,
  itemisedCharges,
  requireBills,
  requirePrimary,
} from "@/units/bill-analysis/checks/common";
import {
  abs,
  big,
  byText,
  categoryKey,
  listFact,
  thousandths,
  ZERO,
  type CheckContext,
  type OutcomeBuilder,
} from "@/units/bill-analysis/checks/context";
import { roundDiv } from "@/units/bill-analysis/builder/consistency";
import { normaliseBillNumber } from "@/units/bill-analysis/builder/pages";
import { billTotalOf } from "@/units/bill-analysis/builder/totals";
import { calendarDaysInclusive } from "@/units/bill-analysis/parse/dates";
import { containsPhrase } from "@/units/bill-analysis/parse/normalise";

/*
 * The duplicate checks (functional-spec.md section 10.2; BR8.1 to BR8.6). Lines are grouped by
 * keys in maps, never compared pair by pair (security-design.md section 9). Lines with no service
 * date are not judged here (DOC-01 reports them). The affected amount is the net amount of every
 * repeat after the first, each line counted once (BR6.10).
 */

/**
 * A line's duplicate key, or `skip` when a value is not printed or did not parse. A key built
 * on a value still to confirm is marked `low`: a group holding such a line waits (BR6.5).
 */
type Keyed =
  | { readonly state: "ok"; readonly key: string; readonly low: boolean }
  | { readonly state: "skip" };

/** A line's duplicate key: item, date, quantity, rate and net amount (BR8.1). */
function duplicateKey(context: CheckContext, line: BillLine, withRate = true): Keyed {
  if (!line.serviceDate) return { state: "skip" };
  const uses = context.uses([
    [line.serviceDate, "date"],
    [line.netAmount, "money"],
    ...(line.quantity ? [[line.quantity, "quantity"] as const] : []),
    ...(withRate && line.unitRate ? [[line.unitRate, "money"] as const] : []),
  ]);
  if (uses === "absent" || uses === "unparsed") return { state: "skip" };
  const low = uses === "to-confirm" || (!line.catalogueEntryId && context.descriptionLow(line));
  const parts = [
    context.itemOf(line),
    line.serviceDate.value!,
    line.quantity ? String(line.quantity.value) : "-",
    withRate && line.unitRate ? String(line.unitRate.value) : "-",
    String(line.netAmount.value),
  ];
  return { state: "ok", key: parts.join("|"), low };
}

/** The net amount of every line after the first (BR6.10). */
const repeatsAmount = (lines: readonly BillLine[]) =>
  lines.slice(1).reduce((s, l) => s + big(l.netAmount.value ?? 0), ZERO);

/** The line shares of a repeat: the first line ₹0, every repeat its own net (C10, CN-20). */
const repeatShares = (lines: readonly BillLine[]) =>
  lines.map((l, i) => [l, i === 0 ? ZERO : big(l.netAmount.value ?? 0)] as const);

/** Each line's own net amount as its share. */
const netShares = (lines: readonly BillLine[]) =>
  lines.map((l) => [l, big(Math.max(0, l.netAmount.value ?? 0))] as const);

/**
 * DUP-01: the same item with the same date, quantity, rate and amount on two lines of one bill.
 * Likely error (High) when the item is at most once a day or every line shares the hospital's
 * line code and time; Worth asking (Medium) otherwise (Q6 A). A reversal of equal and opposite
 * amount cancels one repeat (BR8.1).
 */
export const dup01: CheckFn = (context, out) => {
  const all = itemisedCharges(context, out);
  if (all.length === 0) return;
  let dated = 0;
  for (const doc of context.checkedDocs) {
    const keyed: { line: BillLine; key: string; low: boolean }[] = [];
    for (const line of context.chargesOf(doc)) {
      const k = duplicateKey(context, line);
      if (k.state === "skip") continue;
      dated += 1;
      keyed.push({ line, key: k.key, low: k.low });
    }
    // The reversal lines of each item (CN-FU7, NFR Req R-10). A reversal of equal and opposite
    // amount cancels one repeat; one used to cancel leaves the pool, so a later group of the same
    // item cannot use it again.
    const reversalPool = new Map<string, BillLine[]>();
    for (const line of context.linesOf(doc)) {
      if (line.lineKind !== "reversal") continue;
      const item = context.itemOf(line);
      reversalPool.set(item, [...(reversalPool.get(item) ?? []), line]);
    }
    for (const group of groupBy(keyed, (k) => k.key)) {
      const lines = group.map((g) => g.line);
      // A group of one line repeats nothing: it never waits, whatever the reversals hold.
      if (lines.length < 2) continue;
      const pool = reversalPool.get(context.itemOf(lines[0])) ?? [];
      // A reversal of this item still to confirm might cancel a repeat, or might not, once its
      // amount is known: the group waits before any cancel or exit (R-10). Any reversal of the
      // item counts, not only one whose read amount cancels, since a misread amount may not match.
      if (pool.some((r) => r.toConfirm)) {
        out.wait();
        continue;
      }
      const used = takeCancelling(pool, lines[0].netAmount.value!, lines.length - 1);
      const counted = lines.slice(0, lines.length - used.length);
      if (counted.length < 2) continue;
      if (group.some((g) => g.low)) {
        out.wait();
        continue;
      }
      const entry = context.entryOf(counted[0]);
      const sameCodeAndTime = counted.every(
        (l) =>
          l.hospitalCode !== undefined &&
          l.hospitalCode === counted[0].hospitalCode &&
          l.serviceTime?.value !== undefined &&
          l.serviceTime.value === counted[0].serviceTime?.value,
      );
      const onceADay = entry?.maxPerDay === 1;
      const likely = onceADay || sameCodeAndTime;
      out.add({
        key: counted.map((l) => l.lineKey),
        suggestedClass: likely ? "likely-error" : "worth-asking",
        confidence: likely ? "high" : "medium",
        lines: counted,
        billed: repeatsAmount(counted) + big(counted[0].netAmount.value ?? 0),
        expected: big(counted[0].netAmount.value ?? 0),
        affected: repeatsAmount(counted),
        shares: repeatShares(counted),
        reads: used,
        facts: {
          repeats: counted.length - 1,
          serviceDate: counted[0].serviceDate!.value!,
          basis: onceADay ? "once-a-day" : sameCodeAndTime ? "same-code-and-time" : "same-values",
        },
      });
    }
  }
  if (dated === 0) out.cannot("missing-data", "service-date");
};

/**
 * Takes from the pool up to `most` reversals whose amount is equal and opposite to `net`, in bill
 * order, and returns them; the pool keeps the rest.
 */
function takeCancelling(pool: BillLine[], net: number, most: number): BillLine[] {
  const used: BillLine[] = [];
  for (let i = 0; i < pool.length && used.length < most;) {
    if (pool[i].netAmount.value === -net) used.push(...pool.splice(i, 1));
    else i += 1;
  }
  return used;
}

/** A cross-bill key: item (with strength when no entry), date, quantity and net amount (BR8.2). */
function crossBillKey(context: CheckContext, line: BillLine): Keyed {
  const k = duplicateKey(context, line, false);
  if (k.state !== "ok") return k;
  const strength = line.catalogueEntryId ? "" : (line.drugIdentity?.strength ?? "");
  return { ...k, key: `${k.key}|${strength}` };
}

/**
 * DUP-06: the same item on the primary bill and on a separate pharmacy bill counted in the case
 * total (not carried in) is a Likely error naming both lines; a carried-in pharmacy bill is not
 * compared item by item (BR8.2). With no separate pharmacy bill there is nothing to compare.
 */
export const dup06: CheckFn = (context, out) => {
  const primary = requirePrimary(context, out);
  if (!primary) return;
  const pharmacy = context.checkedDocs.filter((d) => d.role === "pharmacy");
  if (pharmacy.length === 0) {
    out.note = "no-pharmacy-bill";
    return;
  }
  const separate = pharmacy.filter((d) => d.inCaseTotal);
  if (separate.length === 0) {
    out.note = "pharmacy-bill-carried-in";
    return;
  }
  const hospital = new Map<string, { line: BillLine; low: boolean }[]>();
  for (const line of context.chargesOf(primary)) {
    const k = crossBillKey(context, line);
    if (k.state !== "ok") continue;
    hospital.set(k.key, [...(hospital.get(k.key) ?? []), { line, low: k.low }]);
  }
  for (const doc of separate) {
    for (const line of context.chargesOf(doc)) {
      const k = crossBillKey(context, line);
      if (k.state !== "ok") continue;
      const match = hospital.get(k.key)?.shift();
      if (!match) continue;
      if (k.low || match.low) {
        out.wait();
        continue;
      }
      out.add({
        key: [match.line.lineKey, line.lineKey],
        suggestedClass: "likely-error",
        confidence: "high",
        lines: [match.line, line],
        billed: big(line.netAmount.value!) * BigInt(2),
        expected: big(line.netAmount.value!),
        affected: big(line.netAmount.value!),
        shares: repeatShares([match.line, line]),
        facts: { serviceDate: line.serviceDate!.value!, comparison: "cross-bill" },
      });
    }
  }
};

/** A line's identity on an interim bill and the final bill: date, description and amount. */
function carryKey(context: CheckContext, line: BillLine): string | undefined {
  if (line.serviceDate?.value === undefined || line.netAmount.value === undefined) return undefined;
  return `${line.serviceDate.value}|${context.descriptionOf(line)}|${line.netAmount.value}`;
}

/** Wording that marks a line as an earlier bill brought forward, on normalised text (BR8.3). */
const CARRY_WORDING =
  /\b(?:interim bill|interim bills|previous bill|earlier bill|running bill|carried forward|brought forward|b f|c f)\b/;

/**
 * True when a final-bill line names an interim bill being brought forward: its description holds
 * that interim bill's number, or carry-forward wording (R-03). An amount alone is not enough.
 */
function namesInterim(context: CheckContext, line: BillLine, interim: BillDocument): boolean {
  const text = line.familyDescription ?? line.originalDescription;
  const number = interim.billNumber ? normaliseBillNumber(interim.billNumber) : "";
  if (number.length >= 3 && normaliseBillNumber(text).includes(number)) return true;
  return CARRY_WORDING.test(context.normalise(text));
}

/**
 * DUP-07: at discharge, an interim bill counted twice in the final bill (BR8.3). A carry-forward
 * line is a final-bill line within the calculation tolerance of the interim bill's total whose
 * description names that bill or says it is brought forward. The final bill then:
 * - carries it forward twice: a Likely error (High);
 * - carries it forward and lists every one of its dated lines again: a Likely error (High);
 * - carries it forward and lists only some of its lines again: Worth asking (Medium), naming the
 *   lines found, since the rules do not settle a partial listing (a deviation, R-03).
 * Interim bills are read only as reference (BR6.7).
 */
export const dup07: CheckFn = (context, out) => {
  const stage = context.model.case.billStage;
  if (stage === "still-in-hospital") {
    out.cannot("not-applicable-at-stage");
    return;
  }
  const primary = requirePrimary(context, out);
  if (!primary) return;
  const interims = context.model.billDocuments.filter(
    (d) => d.role === "interim-hospital" && d !== primary,
  );
  if (interims.length === 0) {
    out.note = "no-interim-bill";
    return;
  }
  if (primary.documentType !== "final-bill") {
    out.cannot("missing-document", "final-bill");
    return;
  }
  const tolerance = context.calculationTolerance;
  const finalLines = context.chargesOf(primary);
  for (const interim of interims) {
    const total = billTotalOf(interim.totals);
    if (total === undefined) {
      out.cannot("missing-data", "interim-bill-total");
      continue;
    }
    const carries: BillLine[] = [];
    let waiting = false;
    for (const line of finalLines) {
      if (line.netAmount.value === undefined || !namesInterim(context, line, interim)) continue;
      if (abs(big(line.netAmount.value) - big(total)) > tolerance) continue;
      if (context.uses([[line.netAmount, "money"]]) !== "ok") waiting = true;
      else carries.push(line);
    }
    // A carry line still to confirm could make the pattern "carried forward twice": the interim
    // bill waits, also beside a confirmed carry line (CN-FU7 review).
    if (waiting) {
      out.wait();
      continue;
    }
    if (carries.length === 0) continue;
    const interimLines = context.chargesOf(interim);
    const available = new Map<string, BillLine[]>();
    for (const line of finalLines) {
      if (carries.includes(line)) continue;
      const k = carryKey(context, line);
      if (k) available.set(k, [...(available.get(k) ?? []), line]);
    }
    const listed: BillLine[] = [];
    for (const line of interimLines) {
      const k = carryKey(context, line);
      const found = k ? available.get(k)?.shift() : undefined;
      if (found) listed.push(found);
    }
    const twice = carries.length >= 2;
    const all = interimLines.length > 0 && listed.length === interimLines.length;
    if (!twice && listed.length === 0) continue;
    const carry = carries[0];
    const likely = twice || all;
    const pattern = twice
      ? "carried-forward-twice"
      : all
        ? "carried-forward-and-listed"
        : "carried-forward-and-partly-listed";
    const partial = listed.reduce((s, l) => s + big(Math.max(0, l.netAmount.value ?? 0)), ZERO);
    out.add({
      key: [interim.documentKey, ...carries.map((l) => l.lineKey)],
      suggestedClass: likely ? "likely-error" : "worth-asking",
      confidence: likely ? "high" : "medium",
      lines: twice ? carries : [carry, ...listed],
      documents: [...interim.fileIds, ...primary.fileIds],
      billed: big(carry.netAmount.value!) * BigInt(2),
      expected: big(carry.netAmount.value!),
      affected: likely ? big(carry.netAmount.value!) : partial,
      // The carried-forward line is the first counted; the repeat is the later carry or the
      // lines listed again.
      shares: twice ? repeatShares(carries) : [[carry, ZERO], ...netShares(listed)],
      // The interim bill's lines were compared with the final bill's without being cited.
      reads: interimLines,
      facts: {
        pattern,
        interimTotal: total,
        interimLines: interimLines.length,
        listedAgain: listed.length,
      },
    });
  }
};

/** True when the discharge summary notes the investigation (BR8.4). */
function noted(context: CheckContext, line: BillLine, notes: readonly string[]): boolean {
  const entry = context.entryOf(line);
  const names = [entry?.name, ...(entry?.aliases ?? []), line.originalDescription]
    .filter((n): n is string => n !== undefined)
    .map((n) => context.normalise(n))
    .filter((n) => n.length > 0);
  return notes.some((note) =>
    names.some((name) => containsPhrase(note, name) || containsPhrase(name, note)),
  );
}

/**
 * DUP-03 (shadow): the same investigation on two different days within
 * `repeatInvestigationWindowDays` (counted like the stay, both days included) is Worth asking,
 * unless the discharge summary notes that investigation (BR8.4).
 */
export const dup03: CheckFn = (context, out) => {
  const window = context.settings.repeatInvestigationWindowDays;
  if (window === undefined) {
    out.cannot("no-reference-data", "repeat-investigation-window");
    return;
  }
  const summary = context.model.clinicalSummary;
  if (!summary) {
    out.cannot("missing-document", "discharge-summary");
    return;
  }
  const lines = itemisedCharges(context, out);
  if (lines.length === 0) return;
  const notes = summary.notedInvestigations.map((n) => context.normalise(n));
  const investigations = lines.filter((l) => context.entryOf(l)?.kind === "investigation");
  for (const group of groupBy(investigations, (l) => l.catalogueEntryId)) {
    const dated: BillLine[] = [];
    const low = new Set<BillLine>();
    for (const line of group) {
      const state = context.uses([[line.serviceDate, "date"]]);
      if (state === "absent" || state === "unparsed") continue;
      dated.push(line);
      if (state === "to-confirm") low.add(line);
    }
    dated.sort((a, b) => byText(a.serviceDate!.value!, b.serviceDate!.value!) || a.order - b.order);
    // A sliding window: a window starts at every line, so every pair of days inside the window
    // is examined; a window wholly inside the one before it adds nothing new (R-04).
    if (dated.length < 2 || noted(context, dated[0], notes)) continue;
    let previousEnd = -1;
    for (let i = 0; i < dated.length; i += 1) {
      const first = dated[i].serviceDate!.value!;
      let j = i + 1;
      while (
        j < dated.length &&
        calendarDaysInclusive(first, dated[j].serviceDate!.value!) <= window
      ) {
        j += 1;
      }
      if (j <= previousEnd) continue; // inside the previous window
      const run = dated.slice(i, j);
      const days = new Set(run.map((l) => l.serviceDate!.value!));
      if (days.size < 2) continue;
      previousEnd = j;
      if (run.some((l) => low.has(l))) {
        out.wait();
        continue;
      }
      out.add({
        key: run.map((l) => l.lineKey),
        suggestedClass: "worth-asking",
        confidence: "medium",
        lines: run,
        affected: repeatsAmount(run),
        shares: repeatShares(run),
        facts: {
          days: listFact([...days].sort(byText)),
          windowDays: window,
          convention: context.settings.dayConvention,
        },
      });
    }
  }
};

/**
 * DUP-04 (shadow): consultant visits by the same doctor on the same day beyond
 * `maxConsultantVisitsPerDay` are Worth asking, listing the visits (BR8.5). Lines with no doctor
 * or no date are not judged.
 */
export const dup04: CheckFn = (context, out) => {
  const max = context.settings.maxConsultantVisitsPerDay;
  if (max === undefined) {
    out.cannot("no-reference-data", "max-consultant-visits");
    return;
  }
  const lines = itemisedCharges(context, out);
  if (lines.length === 0) return;
  const visits: BillLine[] = [];
  const low = new Set<BillLine>();
  for (const line of lines) {
    if (line.feeType !== "consultant-visit" || !line.doctor) continue;
    const state = context.uses([
      [line.serviceDate, "date"],
      [line.netAmount, "money"],
      ...(line.quantity ? [[line.quantity, "quantity"] as const] : []),
    ]);
    if (state === "absent" || state === "unparsed") continue;
    visits.push(line);
    if (state === "to-confirm") low.add(line);
  }
  for (const group of groupBy(
    visits,
    (l) => `${context.normalise(l.doctor!)}|${l.serviceDate!.value!}`,
  )) {
    const count = group.reduce((s, l) => s + thousandths(l.quantity?.value ?? 1), ZERO);
    const allowed = BigInt(max * 1000);
    if (count <= allowed) continue;
    if (group.some((l) => low.has(l))) {
      out.wait();
      continue;
    }
    let remaining = allowed;
    let affected = ZERO;
    const shares: (readonly [BillLine, bigint])[] = [];
    for (const line of group) {
      const q = thousandths(line.quantity?.value ?? 1);
      if (q <= remaining) {
        remaining -= q;
        shares.push([line, ZERO]);
        continue;
      }
      const extra = q - remaining;
      remaining = ZERO;
      const share = q === ZERO ? ZERO : roundDiv(big(line.netAmount.value!) * extra, q);
      affected += share;
      shares.push([line, share]);
    }
    out.add({
      key: group.map((l) => l.lineKey),
      suggestedClass: "worth-asking",
      confidence: "medium",
      lines: group,
      affected,
      shares,
      facts: {
        visits: Number(count) / 1000,
        maxPerDay: max,
        serviceDate: group[0].serviceDate!.value!,
      },
    });
  }
};

/** The categories a package's exclusions name, as normalised text (BR8.6). */
function excludedCategories(context: CheckContext): Set<string> {
  const terms = context.model.packageTerms;
  const exclusions = (terms?.exclusions ?? [])
    .flatMap((e) => (e.value !== undefined ? [context.normalise(e.value)] : []))
    .filter((e) => e.length > 0);
  const out = new Set<string>();
  for (const line of context.checkedCharges()) {
    const category = context.normalise(line.category);
    if (exclusions.some((e) => containsPhrase(e, category) || containsPhrase(category, e))) {
      out.add(line.category);
    }
  }
  return out;
}

/** Categories that are never itemised services of a package. */
const NOT_SERVICES = new Set([
  "Package",
  "Taxes",
  "Discounts/Adjustments",
  "Administrative & Registration",
]);

/**
 * DUP-05 (shadow): a bill charging a package and also itemising services dated within the
 * package period, in categories the package terms do not exclude, is Worth asking. Without package
 * terms the period is the stay (BR8.6).
 */
export const dup05: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  const withPackage = context.checkedDocs.filter((d) =>
    context.chargesOf(d).some((l) => l.category === "Package"),
  );
  if (withPackage.length === 0) {
    out.note = "no-package";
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
  const days = context.model.packageTerms?.packageDays?.value;
  const end = days !== undefined ? addDays(stay.from, Math.ceil(days) - 1) : stay.to;
  const excluded = excludedCategories(context);
  for (const doc of withPackage) packageAndItems(context, out, doc, stay.from, end, excluded);
};

function packageAndItems(
  context: CheckContext,
  out: OutcomeBuilder,
  doc: BillDocument,
  from: string,
  to: string,
  excluded: ReadonlySet<string>,
): void {
  const charges = context.chargesOf(doc);
  const packages = charges.filter((l) => l.category === "Package");
  const items: BillLine[] = [];
  let waiting = 0;
  for (const line of charges) {
    if (NOT_SERVICES.has(line.category) || excluded.has(line.category)) continue;
    const state = context.uses([[line.serviceDate, "date"]]);
    if (state === "absent" || state === "unparsed") continue;
    // A date still to confirm might fall inside the period once confirmed, whatever was read, so
    // the line waits before the period is applied (CN-FU7 review).
    if (state === "to-confirm") {
      waiting += 1;
      continue;
    }
    const date = line.serviceDate!.value!;
    if (date < from || date > to) continue;
    items.push(line);
  }
  // An item left out because its date is still to confirm waits, also beside the items reported.
  if (waiting > 0) out.wait();
  if (items.length === 0) return;
  out.add({
    key: [doc.documentKey, ...packages.map((l) => l.lineKey), ...items.map((l) => l.lineKey)],
    suggestedClass: "worth-asking",
    confidence: "medium",
    lines: [...packages, ...items],
    affected: items.reduce((s, l) => s + big(Math.max(0, l.netAmount.value ?? 0)), ZERO),
    shares: [...packages.map((l) => [l, ZERO] as const), ...netShares(items)],
    facts: {
      itemisedSections: [...new Set(items.map((l) => categoryKey(l.category)))]
        .sort(byText)
        .join(","),
      periodFrom: from,
      periodTo: to,
    },
  });
}

/** An ISO date plus a number of days. */
export function addDays(date: string, days: number): string {
  const time = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000;
  return new Date(time).toISOString().slice(0, 10);
}
