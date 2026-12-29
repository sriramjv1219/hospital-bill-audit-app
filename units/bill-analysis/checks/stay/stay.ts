import "server-only";
import type { BillLine } from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import { groupBy, itemisedCharges } from "@/units/bill-analysis/checks/common";
import {
  big,
  byText,
  categoryKey,
  thousandths,
  times,
  ZERO,
  listFact,
  type CheckContext,
} from "@/units/bill-analysis/checks/context";
import { roundDiv } from "@/units/bill-analysis/builder/consistency";

/*
 * The stay and room checks (functional-spec.md section 10.3; BR9.1 to BR9.3, BR10.1). The days of
 * stay are calendar days including both the admission and discharge days, and every finding
 * that uses them states that convention (Q5 A). Still in hospital, LOS-01 counts the stay to the
 * bill date and LOS-03 checks only the before-admission side.
 */

/** A bed-day line's rate per day: its printed rate, else its net amount over its quantity. */
function dailyRate(line: BillLine): bigint | undefined {
  if (line.unitRate?.value !== undefined) return big(line.unitRate.value);
  if (line.netAmount.value === undefined) return undefined;
  const q = thousandths(line.quantity?.value ?? 1);
  return q > ZERO ? roundDiv(big(line.netAmount.value) * BigInt(1000), q) : undefined;
}

/**
 * The bed-day lines that count as days (BR9.2): room and ICU lines whose unit is a day, and lines
 * with no unit whose rate equals the room rate of another bed-day line.
 */
export function bedDayLines(context: CheckContext, lines: readonly BillLine[]): BillLine[] {
  const beds = lines.filter((l) => context.isBedLine(l));
  const withDay = beds.filter((l) => context.hasDayUnit(l));
  const rates = new Map<string, number>();
  for (const line of beds) {
    const rate = dailyRate(line);
    if (rate !== undefined) rates.set(String(rate), (rates.get(String(rate)) ?? 0) + 1);
  }
  const noUnit = beds.filter((l) => {
    if (l.unit !== undefined) return false;
    const rate = dailyRate(l);
    return rate !== undefined && (rates.get(String(rate)) ?? 0) >= 2;
  });
  return [...withDay, ...noUnit].sort((a, b) => a.order - b.order);
}

/**
 * LOS-01: more room and ICU bed days billed than the days of stay is a Likely error showing both
 * and the convention. The amount affected is the extra days times the lowest daily room rate
 * billed (BR9.1, BR9.2, BR6.10).
 */
export const los01: CheckFn = (context, out) => {
  const lines = itemisedCharges(context, out);
  if (lines.length === 0) return;
  const stay = context.stay();
  if (stay.state === "to-confirm") {
    out.wait();
    return;
  }
  if (stay.state === "missing") {
    out.cannot("missing-data", stay.missingInput);
    return;
  }
  const beds = bedDayLines(context, lines);
  if (beds.length === 0) return;
  const state = context.uses(
    beds.flatMap((l) => (l.quantity ? [[l.quantity, "quantity"] as const] : [])),
  );
  if (state === "unparsed") {
    out.wait();
    return;
  }
  const billedDays = beds.reduce((s, l) => s + thousandths(l.quantity?.value ?? 1), ZERO);
  const stayDays = BigInt(stay.days * 1000);
  if (billedDays <= stayDays) return;
  if (state === "to-confirm") {
    out.wait();
    return;
  }
  const rates = beds.flatMap((l) => {
    const r = dailyRate(l);
    return r === undefined ? [] : [r];
  });
  const lowest = rates.reduce<bigint | undefined>(
    (m, r) => (m === undefined || r < m ? r : m),
    undefined,
  );
  const extra = Number(billedDays - stayDays) / 1000;
  const c = context.model.case;
  out.add({
    key: beds.map((l) => l.lineKey),
    suggestedClass: "likely-error",
    confidence: "high",
    lines: beds,
    // Every bed line's rate chose which lines with no unit count as bed days (CN-FU7 review).
    reads: lines.filter((l) => context.isBedLine(l)),
    affected: lowest === undefined ? ZERO : times(extra, lowest),
    facts: {
      daysBilled: Number(billedDays) / 1000,
      daysOfStay: stay.days,
      convention: context.settings.dayConvention,
      stayFrom: stay.from,
      stayTo: stay.to,
      stillInHospital: stay.stillInHospital ? "yes" : "no",
      ...(c.admissionTime?.value &&
      c.admissionTime.confidence >= context.settings.lowConfidenceNumbers
        ? { admissionTime: c.admissionTime.value }
        : {}),
      ...(c.dischargeTime?.value &&
      c.dischargeTime.confidence >= context.settings.lowConfidenceNumbers
        ? { dischargeTime: c.dischargeTime.value }
        : {}),
    },
  });
};

/**
 * LOS-03: a charge dated before admission or after discharge is a Likely error naming the line
 * and its date; still in hospital only the before-admission side runs. Lines with no date are not
 * judged here (DOC-01 reports them) (BR9.3).
 */
export const los03: CheckFn = (context, out) => {
  const lines = itemisedCharges(context, out);
  if (lines.length === 0) return;
  const admission = context.caseDate(context.model.case.admissionDate);
  if (admission.state === "to-confirm") {
    out.wait();
    return;
  }
  if (admission.state === "absent") {
    out.cannot("missing-data", "admission-date");
    return;
  }
  const stillIn = context.model.case.billStage === "still-in-hospital";
  const discharge = stillIn ? undefined : context.caseDate(context.model.case.dischargeDate);
  const dischargeOn = discharge?.state === "ok" ? discharge.value : undefined;
  for (const line of lines) {
    const state = context.uses([[line.serviceDate, "date"]]);
    if (state === "absent" || state === "unparsed") continue;
    const date = line.serviceDate!.value!;
    const before = date < admission.value;
    const after = dischargeOn !== undefined && date > dischargeOn;
    if (!before && !after) continue;
    if (state === "to-confirm" || (after && discharge?.state === "to-confirm")) {
      out.wait();
      continue;
    }
    out.add({
      key: [line.lineKey],
      suggestedClass: "likely-error",
      confidence: "high",
      lines: [line],
      affected: big(Math.max(0, line.netAmount.value ?? 0)),
      facts: {
        serviceDate: date,
        side: before ? "before-admission" : "after-discharge",
        admissionDate: admission.value,
        ...(dischargeOn ? { dischargeDate: dischargeOn } : {}),
      },
    });
  }
};

/**
 * RM-02: within one room category, different daily rates on different days are a Likely error
 * listing each rate with its dates; a change of room category is not. Lines whose room category
 * cannot be found could not run (BR10.1). Affected: each line's rate above the lowest, times its
 * quantity (BR6.10).
 */
export const rm02: CheckFn = (context, out) => {
  const lines = itemisedCharges(context, out);
  if (lines.length === 0) return;
  const beds = lines.filter((l) => context.isBedLine(l));
  if (beds.some((l) => l.roomCategory === undefined)) out.cannot("missing-data", "room-category");
  const tolerance = context.priceTolerance;
  for (const group of groupBy(beds, (l) => l.roomCategory)) {
    const rated: { line: BillLine; rate: bigint; low: boolean }[] = [];
    for (const line of group) {
      const state = context.uses([[line.unitRate, "money"]]);
      if (state === "absent" || state === "unparsed") continue;
      rated.push({ line, rate: big(line.unitRate!.value!), low: state === "to-confirm" });
    }
    if (rated.length < 2) continue;
    const lowest = rated.reduce((m, r) => (r.rate < m ? r.rate : m), rated[0].rate);
    const highest = rated.reduce((m, r) => (r.rate > m ? r.rate : m), rated[0].rate);
    if (highest - lowest <= tolerance) continue;
    if (rated.some((r) => r.low)) {
      out.wait();
      continue;
    }
    const affected = rated.reduce(
      (s, r) => s + times(r.line.quantity?.value ?? 1, r.rate - lowest),
      ZERO,
    );
    const dates = rated.map((r) => r.line.serviceDate?.value ?? "undated");
    out.add({
      key: rated.map((r) => r.line.lineKey),
      suggestedClass: "likely-error",
      confidence: "high",
      lines: rated.map((r) => r.line),
      billed: highest,
      expected: lowest,
      affected,
      facts: {
        roomCategory: categoryKey(group[0].roomCategory!),
        lines: rated.length,
        rates: listFact(rated.map((r) => r.rate)),
        dates: listFact(dates),
        distinctRates: listFact([...new Set(rated.map((r) => String(r.rate)))].sort(byText)),
      },
    });
  }
};
