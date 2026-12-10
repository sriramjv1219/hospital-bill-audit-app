import "server-only";
import type { BillLine, ImplantEvidence } from "@/units/bill-analysis/model/billModel";
import type { CheckFn } from "@/units/bill-analysis/checks/check";
import { groupBy, requireBills } from "@/units/bill-analysis/checks/common";
import {
  big,
  byText,
  tenThousandths,
  thousandths,
  times,
  ZERO,
  listFact,
  type CheckContext,
  type OutcomeBuilder,
} from "@/units/bill-analysis/checks/context";
import { roundDiv } from "@/units/bill-analysis/builder/consistency";
import { printedPackSize } from "@/units/bill-analysis/builder/matching";

/*
 * The price checks (functional-spec.md section 10.4; BR11.1 to BR12.2). A charge counts as above
 * its limit only when it is more than `priceTolerancePaise` above it, so a charge exactly at its
 * limit gives no finding (BR6.8). The only references a price result may give are the printed
 * MRP, an NPPA ceiling price or device cap; CGHS, PM-JAY and internal benchmarks are never a
 * reason, and these checks have no access to any other list (BR6.12). The affected amount is the
 * unit price above the limit times the quantity (BR6.10).
 */

/** Lines of the checked bills in one category. */
const linesIn = (context: CheckContext, category: BillLine["category"]) =>
  context.checkedCharges().filter((l) => l.category === category);

/**
 * Compares lines' unit rates with their printed MRP, the MRP of the billed unit with no conversion
 * (BR11.1): RX-01 for drugs, CON-04 for consumables (BR11.2, BR12.1).
 */
function aboveMrp(
  context: CheckContext,
  out: OutcomeBuilder,
  category: BillLine["category"],
): void {
  if (!requireBills(context, out)) return;
  const lines = linesIn(context, category);
  if (lines.length === 0) {
    out.note = "no-lines";
    return;
  }
  const withMrp = lines.filter((l) => l.mrp);
  if (withMrp.length === 0) {
    out.cannot("missing-data", "mrp"); // DOC-06 reports drug lines without an MRP
    return;
  }
  let judged = 0;
  for (const line of withMrp) {
    const state = context.uses([
      [line.mrp, "money"],
      [line.unitRate, "money"],
      ...(line.quantity ? [[line.quantity, "quantity"] as const] : []),
    ]);
    if (state === "absent") continue;
    judged += 1;
    if (state === "unparsed") {
      out.wait();
      continue;
    }
    const rate = big(line.unitRate!.value!);
    const mrp = big(line.mrp!.value!);
    if (rate - mrp <= context.priceTolerance) continue;
    if (state === "to-confirm") {
      out.wait();
      continue;
    }
    out.add({
      key: [line.lineKey],
      suggestedClass: "likely-error",
      confidence: "high",
      lines: [line],
      billed: rate,
      expected: mrp,
      affected: times(line.quantity?.value ?? 1, rate - mrp),
      reference: { list: "printed-mrp", version: "as-printed", value: Number(mrp) },
      facts: { quantity: line.quantity?.value ?? 1, unit: "billed-unit" },
    });
  }
  if (judged === 0) out.cannot("missing-data", "unit-rate");
}

/** RX-01: a drug charged above its printed MRP (BR11.1, BR11.2). */
export const rx01: CheckFn = (context, out) => aboveMrp(context, out, "Pharmacy (drugs)");

/** CON-04: a consumable charged above its printed MRP (BR12.1). */
export const con04: CheckFn = (context, out) => aboveMrp(context, out, "Medical Consumables");

/**
 * Single units by their canonical name, normalised (BR11.3). A line billed per one of these is
 * compared with a ceiling only when the ceiling is set per the same unit; any other single unit
 * (for example `each` or `nos`) names no unit and could not run.
 */
const SINGLE_UNITS: ReadonlyMap<string, string> = new Map([
  ["tablet", "tablet"],
  ["tablets", "tablet"],
  ["tab", "tablet"],
  ["tabs", "tablet"],
  ["capsule", "capsule"],
  ["capsules", "capsule"],
  ["cap", "capsule"],
  ["caps", "capsule"],
  ["vial", "vial"],
  ["vials", "vial"],
  ["ml", "ml"],
  ["ampoule", "ampoule"],
  ["ampoules", "ampoule"],
  ["amp", "ampoule"],
]);

/** The canonical name of a single unit, or undefined when it names none. */
export function canonicalUnit(context: CheckContext, unit: string): string | undefined {
  return SINGLE_UNITS.get(context.normalise(unit));
}
const PACK_UNITS = /\b(?:strip|strips|pack|packs|bottle|bottles|box|boxes)\b/;

/** How a line is billed: per ceiling unit, per pack (with its size if known), or unknown. */
function billedAs(
  context: CheckContext,
  line: BillLine,
): { kind: "unit"; unit: string } | { kind: "pack"; size?: number } | { kind: "unknown" } {
  const unit = line.unit ? context.normalise(line.unit) : "";
  const description = line.familyDescription ?? line.originalDescription;
  const printed = printedPackSize(description);
  if (PACK_UNITS.test(unit) || (unit === "" && PACK_UNITS.test(context.normalise(description)))) {
    const size = printed ?? line.drugIdentity?.packSize;
    return size !== undefined ? { kind: "pack", size } : { kind: "pack" };
  }
  const single = SINGLE_UNITS.get(unit);
  return single ? { kind: "unit", unit: single } : { kind: "unknown" };
}

/** A limit with GST added, rounded once at the end (Functional Design R-15; contracts BR2.5). */
export function withGst(base: bigint, rate: bigint, multiplier: number): bigint {
  return roundDiv(base * (BigInt(10_000) + rate) * thousandths(multiplier), BigInt(10_000_000));
}

/**
 * RX-02: a scheduled formulation charged above its NPPA ceiling price plus GST is a Likely error
 * citing the ceiling and its reference-data version. The limit per ceiling unit is the ceiling
 * times one plus the GST rate for its key; a line billed per pack of known size is compared with
 * that times the pack size, rounded once; any other unit could not run, and a pack size is never
 * guessed (BR11.3; Functional Design R-15; S15).
 */
export const rx02: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  const ceilings = context.refs?.nppaCeilings;
  if (!ceilings || Object.keys(ceilings).length === 0) {
    out.cannot("no-reference-data", "nppa-ceiling-list");
    return;
  }
  const drugs = linesIn(context, "Pharmacy (drugs)").filter((l) => l.drugIdentity?.ceilingKey);
  if (drugs.length === 0) {
    out.note = "no-scheduled-formulation";
    return;
  }
  for (const line of drugs) {
    const key = line.drugIdentity!.ceilingKey!;
    const ceiling = ceilings[key];
    if (!ceiling) {
      out.cannot("no-reference-data", "nppa-ceiling-list");
      continue;
    }
    const gst = context.settings.gstOnCeilingPrices?.[key];
    const rate = gst === undefined ? undefined : tenThousandths(gst);
    if (rate === undefined) {
      out.cannot("no-reference-data", "gst-rate");
      continue;
    }
    const billed = billedAs(context, line);
    if (billed.kind === "unknown" || (billed.kind === "pack" && billed.size === undefined)) {
      out.cannot("units-not-comparable", "pack-size-or-unit");
      continue;
    }
    // A line billed per one unit is compared only with a ceiling set per that same unit (BR11.3).
    if (billed.kind === "unit" && billed.unit !== canonicalUnit(context, ceiling.unit)) {
      out.cannot("units-not-comparable", "ceiling-unit");
      continue;
    }
    const state = context.uses([
      [line.unitRate, "money"],
      ...(line.quantity ? [[line.quantity, "quantity"] as const] : []),
    ]);
    if (state === "absent") {
      out.cannot("missing-data", "unit-rate");
      continue;
    }
    if (state === "unparsed") {
      out.wait();
      continue;
    }
    const multiplier = billed.kind === "pack" ? billed.size! : 1;
    const limit = withGst(big(ceiling.ceilingPaisePerUnit), rate, multiplier);
    const charged = big(line.unitRate!.value!);
    if (charged - limit <= context.priceTolerance) continue;
    if (state === "to-confirm") {
      out.wait();
      continue;
    }
    out.add({
      key: [line.lineKey],
      suggestedClass: "likely-error",
      confidence: "high",
      lines: [line],
      billed: charged,
      expected: limit,
      affected: times(line.quantity?.value ?? 1, charged - limit),
      reference: {
        list: "nppa-ceiling",
        version: context.version("nppa-ceilings"),
        itemKey: key,
        value: Number(limit),
      },
      facts: {
        ceilingPerUnit: ceiling.ceilingPaisePerUnit,
        ceilingUnit: ceiling.unit,
        gstRate: gst!,
        billedPer: billed.kind === "pack" ? "pack" : "unit",
        packSize: multiplier,
        quantity: line.quantity?.value ?? 1,
      },
    });
  }
};

/**
 * RX-03: the same drug at different unit rates in one bill is a Likely error listing each rate
 * with its lines; lines are grouped by catalogue entry (else normalised description, strength and
 * form) and by how they are billed, so a strip is never compared with a tablet (BR11.4).
 */
export const rx03: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  let any = false;
  for (const doc of context.checkedDocs) {
    const drugs = context.chargesOf(doc).filter((l) => l.category === "Pharmacy (drugs)");
    if (drugs.length > 0) any = true;
    const identity = (l: BillLine) => {
      const item = l.catalogueEntryId
        ? `entry:${l.catalogueEntryId}`
        : `text:${context.descriptionOf(l)}|${l.drugIdentity?.strength ?? ""}|${l.drugIdentity?.dosageForm ?? ""}`;
      return item === "text:||" ? undefined : `${item}|${l.unit ? context.normalise(l.unit) : "-"}`;
    };
    const unknown = drugs.filter((l) => identity(l) === undefined);
    if (unknown.length > 0) out.cannot("missing-data", "drug-identity");
    for (const group of groupBy(drugs, identity)) {
      const rated: { line: BillLine; rate: bigint; low: boolean }[] = [];
      for (const line of group) {
        const state = context.uses([
          [line.unitRate, "money"],
          ...(line.quantity ? [[line.quantity, "quantity"] as const] : []),
        ]);
        if (state === "absent" || state === "unparsed") continue;
        rated.push({ line, rate: big(line.unitRate!.value!), low: state === "to-confirm" });
      }
      if (rated.length < 2) continue;
      const lowest = rated.reduce((m, r) => (r.rate < m ? r.rate : m), rated[0].rate);
      const highest = rated.reduce((m, r) => (r.rate > m ? r.rate : m), rated[0].rate);
      if (highest - lowest <= context.priceTolerance) continue;
      if (rated.some((r) => r.low)) {
        out.wait();
        continue;
      }
      out.add({
        key: rated.map((r) => r.line.lineKey),
        suggestedClass: "likely-error",
        confidence: "high",
        lines: rated.map((r) => r.line),
        billed: highest,
        expected: lowest,
        affected: rated.reduce(
          (s, r) => s + times(r.line.quantity?.value ?? 1, r.rate - lowest),
          ZERO,
        ),
        // Each line carries its own overcharge above the lowest rate.
        shares: rated.map((r) => [r.line, times(r.line.quantity?.value ?? 1, r.rate - lowest)]),
        facts: {
          lines: rated.length,
          rates: listFact(rated.map((r) => r.rate)),
          distinctRates: listFact([...new Set(rated.map((r) => String(r.rate)))].sort(byText)),
        },
      });
    }
  }
  if (!any) out.note = "no-lines";
};

/** The implant evidence for a line: same model, else the only evidence for the only implant line. */
function evidenceFor(
  context: CheckContext,
  line: BillLine,
  implantLines: number,
): ImplantEvidence | undefined {
  const evidence = context.model.implantEvidence;
  const model = line.implantDetails?.model;
  if (model) {
    const wanted = context.normalise(model);
    return evidence.find((e) => e.model?.value && context.normalise(e.model.value) === wanted);
  }
  return evidence.length === 1 && implantLines === 1 ? evidence[0] : undefined;
}

/**
 * IMP-02: a coronary stent or knee implant above its NPPA device cap plus GST, or another implant
 * above the MRP on its invoice, sticker or line, is a Likely error citing the cap or MRP. With no
 * invoice or sticker and no MRP printed it could not run, asking for the implant invoice (BR12.2).
 */
export const imp02: CheckFn = (context, out) => {
  if (!requireBills(context, out)) return;
  const implants = linesIn(context, "Implants & Devices");
  if (implants.length === 0) {
    out.note = "no-lines";
    return;
  }
  for (const line of implants) {
    const kind = line.implantDetails?.deviceKind;
    const capKey = line.implantDetails?.capKey;
    let limit: bigint | undefined;
    let reference: { list: "nppa-device-cap" | "printed-mrp"; version: string; itemKey?: string };
    const uses: (readonly [BillLine["unitRate"], "money"])[] = [];
    if ((kind === "coronary-stent" || kind === "knee-implant") && capKey) {
      const cap = context.refs?.deviceCaps[capKey];
      const gst = context.settings.gstOnCeilingPrices?.[capKey];
      const rate = gst === undefined ? undefined : tenThousandths(gst);
      if (!cap) {
        out.cannot("no-reference-data", "nppa-device-cap-list");
        continue;
      }
      if (rate === undefined) {
        out.cannot("no-reference-data", "gst-rate");
        continue;
      }
      limit = withGst(big(cap.capPaise), rate, 1);
      reference = {
        list: "nppa-device-cap",
        version: context.version("nppa-device-caps"),
        itemKey: capKey,
      };
    } else {
      const evidence = evidenceFor(context, line, implants.length);
      const mrp = evidence?.mrp ?? line.mrp;
      if (!mrp) {
        out.cannot("missing-document", "implant-invoice-or-sticker");
        continue;
      }
      uses.push([mrp, "money"]);
      reference = { list: "printed-mrp", version: "as-printed" };
      if (mrp.value !== undefined) limit = big(mrp.value);
    }
    // Per unit with a rate; otherwise the line total against the limit times its quantity.
    const perUnit = line.unitRate !== undefined;
    if (!perUnit && !line.quantity) {
      out.cannot("missing-data", "unit-rate-or-quantity");
      continue;
    }
    const price = perUnit ? line.unitRate! : line.netAmount;
    const state = context.uses([
      ...uses,
      [price, "money"],
      ...(line.quantity ? [[line.quantity, "quantity"] as const] : []),
    ]);
    if (state === "absent") continue;
    if (state === "unparsed" || limit === undefined) {
      out.wait();
      continue;
    }
    const quantity = line.quantity?.value ?? 1;
    const charged = big(price.value!);
    const allowed = perUnit ? limit : times(quantity, limit);
    if (
      charged - allowed <=
      (perUnit ? context.priceTolerance : times(quantity, context.priceTolerance))
    ) {
      continue;
    }
    if (state === "to-confirm") {
      out.wait();
      continue;
    }
    out.add({
      key: [line.lineKey],
      suggestedClass: "likely-error",
      confidence: "high",
      lines: [line],
      billed: charged,
      expected: allowed,
      affected: perUnit ? times(quantity, charged - limit) : charged - allowed,
      reference: { ...reference, value: Number(limit) },
      facts: {
        deviceKind: kind ?? "other-implant",
        priceField: perUnit ? "unitRate" : "netAmount",
        quantity,
      },
      settlingDocument: "implant-invoice",
    });
  }
};
