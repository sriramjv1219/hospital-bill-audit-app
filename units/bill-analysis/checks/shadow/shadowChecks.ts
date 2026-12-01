import "server-only";
import type { BillLine } from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import { groupBy, itemisedCharges } from "@/units/bill-analysis/checks/common";
import { big, thousandths, ZERO, type CheckContext } from "@/units/bill-analysis/checks/context";
import { roundDiv } from "@/units/bill-analysis/builder/consistency";

/*
 * The shadow capabilities for FR8.6 and FR8.7 (functional-spec.md section 10.7; BR15.1, BR15.2):
 * Worth asking at low confidence, run in shadow, and "could not run - no reference data" until
 * rules-access loads their ranges. Neither ever reaches the family before promotion (BR6.2).
 */

/** An age band such as `30-39` as its two ends, or undefined. */
function band(text: string): [number, number] | undefined {
  const match = /^(\d{1,3})-(\d{1,3})$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2])] : undefined;
}

/** The genders and age bands an entry's item fits, from the reference list or the entry. */
function restrictionOf(
  context: CheckContext,
  line: BillLine,
): { genders?: string[]; ageBands?: string[] } | undefined {
  if (!line.catalogueEntryId) return undefined;
  const listed = context.refs?.itemProfileRestrictions[line.catalogueEntryId];
  const own = context.entryOf(line)?.profileRestriction;
  const split = (v: string | undefined) =>
    v === undefined
      ? undefined
      : v
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
  const genders = listed?.genders ?? split(own?.gender);
  const ageBands = listed?.ageBands ?? split(own?.ageBand);
  if (!genders && !ageBands) return undefined;
  return { ...(genders ? { genders } : {}), ...(ageBands ? { ageBands } : {}) };
}

/**
 * CLN-01 (shadow): an item whose catalogue entry is restricted to another gender or age band than
 * the patient's is Worth asking at low confidence. No restriction loaded for any entry: could not
 * run, no reference data; no gender and no age band on the case: missing data (BR15.1).
 */
export const cln01: CheckFn = (context, out) => {
  const lines = itemisedCharges(context, out);
  if (lines.length === 0) return;
  const anyLoaded =
    Object.keys(context.refs?.itemProfileRestrictions ?? {}).length > 0 ||
    context.model.lines.some((l) => context.entryOf(l)?.profileRestriction !== undefined);
  if (!anyLoaded) {
    out.cannot("no-reference-data", "item-profile-restrictions");
    return;
  }
  const gender = context.model.case.patientGender;
  const ageBand = context.model.case.patientAgeBand;
  if (!gender && !ageBand) {
    out.cannot("missing-data", "patient-age-band-or-gender");
    return;
  }
  const patient = ageBand ? band(ageBand) : undefined;
  for (const line of lines) {
    const restriction = restrictionOf(context, line);
    if (!restriction) continue;
    const genderOutside =
      gender !== undefined &&
      restriction.genders !== undefined &&
      !restriction.genders.includes(gender);
    const ageOutside =
      patient !== undefined &&
      restriction.ageBands !== undefined &&
      !restriction.ageBands.some((b) => {
        const allowed = band(b);
        return allowed !== undefined && patient[0] >= allowed[0] && patient[1] <= allowed[1];
      });
    if (!genderOutside && !ageOutside) continue;
    out.add({
      key: [line.lineKey],
      suggestedClass: "worth-asking",
      confidence: "low",
      lines: [line],
      affected: big(Math.max(0, line.netAmount.value ?? 0)),
      facts: {
        restriction:
          genderOutside && ageOutside ? "gender-and-age" : genderOutside ? "gender" : "age",
        ...(gender ? { patientGender: gender } : {}),
        ...(ageBand ? { patientAgeBand: ageBand } : {}),
      },
    });
  }
};

/**
 * CON-03 (shadow): a consumable whose quantity per day of stay is above its typical daily range
 * is Worth asking at low confidence. No ranges loaded: could not run, no reference data (BR15.2).
 */
export const con03: CheckFn = (context, out) => {
  const ranges = context.refs?.typicalConsumableQuantities;
  if (!ranges || Object.keys(ranges).length === 0) {
    out.cannot("no-reference-data", "typical-consumable-quantities");
    return;
  }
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
  const consumables = lines.filter(
    (l) => l.category === "Medical Consumables" && l.catalogueEntryId && ranges[l.catalogueEntryId],
  );
  for (const group of groupBy(consumables, (l) => l.catalogueEntryId)) {
    const state = context.uses(group.map((l) => [l.quantity, "quantity"] as const));
    if (state === "absent" || state === "unparsed") continue;
    const total = group.reduce((s, l) => s + thousandths(l.quantity!.value!), ZERO);
    const maxPerDay = ranges[group[0].catalogueEntryId!].maxPerDay;
    const allowed = thousandths(maxPerDay) * BigInt(stay.days);
    if (total <= allowed) continue;
    if (state === "to-confirm") {
      out.wait();
      continue;
    }
    const rated = group.find((l) => l.unitRate?.value !== undefined);
    const affected = rated
      ? roundDiv((total - allowed) * big(rated.unitRate!.value!), BigInt(1000))
      : ZERO;
    out.add({
      key: group.map((l) => l.lineKey),
      suggestedClass: "worth-asking",
      confidence: "low",
      lines: group,
      affected,
      facts: {
        quantity: Number(total) / 1000,
        daysOfStay: stay.days,
        typicalMaxPerDay: maxPerDay,
        convention: context.settings.dayConvention,
      },
    });
  }
};
