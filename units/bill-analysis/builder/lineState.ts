import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  CATEGORIES,
  type BillLine,
  type Category,
  type CorrectableField,
  type ImplantEvidence,
  type ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import {
  drugIdentityOf,
  feeTypeOf,
  implantDetailsOf,
  irdaiMapping,
  matchLine,
  roomCategoryOf,
  type CatalogueIndex,
  type Match,
} from "@/units/bill-analysis/builder/matching";
import { formatAmount, parseAmount } from "@/units/bill-analysis/parse/amounts";
import { parseDate } from "@/units/bill-analysis/parse/dates";
import { parseQuantity } from "@/units/bill-analysis/parse/quantities";
import { isLow, type ValueKind } from "@/units/bill-analysis/parse/values";

/*
 * A line's state: its confidence and whether it is to confirm (BR2.7), its catalogue match with
 * the details that follow from it (BR4.3 to BR4.10), and a family fix or confirmation of one of
 * its values (BR5.5 to BR5.7). Shared by the build (which re-applies the family's work, BR3.1)
 * and by applyLineCorrection (W4).
 */

/** The money and number values of a line that BR2.7 judges, with their kinds. */
const LINE_VALUES = [
  ["netAmount", "money"],
  ["grossAmount", "money"],
  ["discount", "money"],
  ["tax", "money"],
  ["unitRate", "money"],
  ["mrp", "money"],
  ["quantity", "quantity"],
  ["serviceDate", "date"],
] as const satisfies readonly (readonly [keyof BillLine, ValueKind])[];

/** The value fields of a line with their kinds. */
export function valuesOf(
  line: BillLine,
): { field: string; value: ValueRead<unknown>; kind: ValueKind }[] {
  const out: { field: string; value: ValueRead<unknown>; kind: ValueKind }[] = [];
  for (const [field, kind] of LINE_VALUES) {
    const value = line[field] as ValueRead<unknown> | undefined;
    if (value) out.push({ field, value, kind });
  }
  return out;
}

/**
 * Recomputes a line's confidence (the lowest among its values and description) and `toConfirm`
 * (BR2.7): true while any amount, the quantity, the rate, the date or the description is low and
 * unconfirmed. A time never holds a line (Functional Design R-13). `confirmed` is true once the
 * family has confirmed or corrected the line and nothing on it is left to confirm.
 */
export function refreshLine(
  line: BillLine,
  settings: AnalysisSettings,
  touched: boolean,
): BillLine {
  const values = valuesOf(line);
  const description: ValueRead<string> = {
    value: line.familyDescription ?? line.originalDescription,
    printed: line.originalDescription,
    confidence: line.descriptionConfidence,
    confirmed: line.descriptionConfirmed,
  };
  const lowDescription =
    (description.value ?? "").trim().length === 0
      ? !description.confirmed
      : isLow(description, "text", settings);
  const toConfirm = lowDescription || values.some((v) => isLow(v.value, v.kind, settings));
  const confidence = Math.min(line.descriptionConfidence, ...values.map((v) => v.value.confidence));
  return { ...line, confidence, toConfirm, confirmed: touched && !toConfirm };
}

/** What re-matching and detailing a line needs from the rest of the model. */
export interface MatchContext {
  readonly index: CatalogueIndex;
  readonly hospital?: string;
  readonly evidence: readonly ImplantEvidence[];
  readonly implantLineCount: number;
}

/** The match of a line on its current description (the family's fix if any; BR4.3, BR5.7). */
export function matchOf(line: BillLine, context: MatchContext): Match {
  if (line.lineKind === "round-off") {
    return { matchStatus: "keyword", category: "Discounts/Adjustments" };
  }
  return matchLine(context.index, {
    description: line.familyDescription ?? line.originalDescription,
    ...(line.hospitalCode ? { hospitalCode: line.hospitalCode } : {}),
    ...(context.hospital ? { hospital: context.hospital } : {}),
    ...(line.billSection ? { section: line.billSection } : {}),
  });
}

type MatchFields =
  | "standardDescription"
  | "catalogueEntryId"
  | "matchStatus"
  | "category"
  | "inclusionTag"
  | "irdaiList"
  | "drugIdentity"
  | "implantDetails"
  | "feeType"
  | "roomCategory";

/** Sets a line's match and the drug, consumable, implant, fee and room details it gives (BR4.7 to BR4.10). */
export function withMatch(
  line: BillLine,
  match: Match,
  context: MatchContext,
  printedImplant: { make?: string; model?: string; batch?: string } = {},
): BillLine {
  const rest = { ...line } as Partial<BillLine>;
  for (const field of [
    "standardDescription",
    "catalogueEntryId",
    "inclusionTag",
    "irdaiList",
    "drugIdentity",
    "implantDetails",
    "feeType",
    "roomCategory",
  ] as const satisfies readonly MatchFields[]) {
    delete rest[field];
  }
  const description = line.familyDescription ?? line.originalDescription;
  const entry = match.entry;
  const irdai = irdaiMapping(entry);
  const drug = drugIdentityOf(entry, description);
  const implant = implantDetailsOf(
    entry,
    match.category,
    printedImplant,
    context.evidence,
    context.implantLineCount,
  );
  const fee = feeTypeOf(entry, match.category, description);
  const room = roomCategoryOf(match.category, description, line.billSection);
  return {
    ...(rest as BillLine),
    ...(entry ? { standardDescription: entry.name, catalogueEntryId: entry.entryId } : {}),
    matchStatus: match.matchStatus,
    category: match.category,
    ...(irdai ?? {}),
    ...(drug ? { drugIdentity: drug } : {}),
    ...(implant && Object.keys(implant).length > 0 ? { implantDetails: implant } : {}),
    ...(fee ? { feeType: fee } : {}),
    ...(room ? { roomCategory: room } : {}),
  };
}

/** A parsed correction value (BR5.5): what it sets, and its text for comparison. */
export type ParsedCorrection =
  | { readonly field: "description"; readonly text: string }
  | { readonly field: "category"; readonly category: Category }
  | { readonly field: "serviceDate"; readonly date: string }
  | { readonly field: "quantity"; readonly quantity: number }
  | {
      readonly field: "unitRate" | "grossAmount" | "discount" | "tax" | "netAmount";
      readonly paise: number;
    };

/**
 * Parses a family's new value as the field's type (BR5.5): amounts as BR2.1 (net amount may be
 * negative; a discount is stored positive), a date day first, a quantity with at most three
 * decimals, a category from the 21, a description as non-empty text. Anything else is
 * `VALIDATION_FAILED`, and nothing changes.
 */
export function parseCorrection(
  field: CorrectableField,
  newValue: string,
): Result<ParsedCorrection> {
  const bad = () => fail("VALIDATION_FAILED", "the new value does not parse as the field's type");
  switch (field) {
    case "description": {
      const text = newValue.trim();
      return text.length > 0 ? ok({ field, text }) : bad();
    }
    case "category":
      return (CATEGORIES as readonly string[]).includes(newValue)
        ? ok({ field, category: newValue as Category })
        : bad();
    case "serviceDate": {
      const date = parseDate(newValue);
      return date ? ok({ field, date }) : bad();
    }
    case "quantity": {
      const quantity = parseQuantity(newValue);
      return quantity && quantity.unit === undefined
        ? ok({ field, quantity: quantity.value })
        : bad();
    }
    default: {
      const parsed = parseAmount(newValue, {
        signed: field === "netAmount",
        subtracted: field === "discount",
      });
      return parsed.kind === "value" ? ok({ field, paise: parsed.paise }) : bad();
    }
  }
}

/** A line value's current value as text, for `oldValue` and for comparing (BR5.6). */
export function currentText(line: BillLine, field: CorrectableField): string {
  switch (field) {
    case "description":
      return line.familyDescription ?? line.originalDescription;
    case "category":
      return line.category;
    case "serviceDate":
      return line.serviceDate?.value ?? line.serviceDate?.printed ?? "";
    case "quantity":
      return line.quantity?.value !== undefined
        ? String(line.quantity.value)
        : (line.quantity?.printed ?? "");
    default: {
      const value = line[field];
      return value?.value !== undefined ? formatAmount(value.value) : (value?.printed ?? "");
    }
  }
}

/** True when the parsed value equals the line's current value (a confirmation, BR5.6). */
export function sameAsCurrent(line: BillLine, parsed: ParsedCorrection): boolean {
  switch (parsed.field) {
    case "description":
      return parsed.text === (line.familyDescription ?? line.originalDescription).trim();
    case "category":
      return parsed.category === line.category;
    case "serviceDate":
      return parsed.date === line.serviceDate?.value;
    case "quantity":
      return parsed.quantity === line.quantity?.value;
    default:
      return parsed.paise === line[parsed.field]?.value;
  }
}

const confirmedValue = <T>(
  previous: ValueRead<T> | undefined,
  value: T,
  text: string,
): ValueRead<T> => ({
  value,
  printed: previous?.printed ?? text,
  confidence: 1,
  confirmed: true,
});

/**
 * Applies a family fix or confirmation to a line (BR5.5 to BR5.7): the value is set, confirmed
 * with confidence 1 (BR2.6); a correction marks the line `correctedByUser`, a confirmation leaves
 * that unchanged. A description fix re-matches the line to the catalogue unless the family has set
 * its category; a category fix sets match status `family` and keeps the catalogue entry only when
 * its category is the family's. The original description is never changed (BR4.2).
 */
export function applyToLine(
  line: BillLine,
  parsed: ParsedCorrection,
  newValue: string,
  kind: "correction" | "confirmation",
  context: MatchContext,
  familySetCategory: boolean,
): BillLine {
  let next: BillLine = { ...line, ...(kind === "correction" ? { correctedByUser: true } : {}) };
  switch (parsed.field) {
    case "description": {
      next = {
        ...next,
        descriptionConfirmed: true,
        descriptionConfidence: 1,
        ...(kind === "correction" ? { familyDescription: parsed.text.slice(0, 500) } : {}),
      };
      if (!familySetCategory) {
        const printed = line.implantDetails ?? {};
        next = withMatch(next, matchOf(next, context), context, {
          ...(printed.make ? { make: printed.make } : {}),
          ...(printed.model ? { model: printed.model } : {}),
          ...(printed.batch ? { batch: printed.batch } : {}),
        });
      }
      break;
    }
    case "category": {
      const keepEntry =
        next.catalogueEntryId !== undefined &&
        context.index.entries.get(next.catalogueEntryId)?.category === parsed.category;
      const rest = { ...next } as Partial<BillLine>;
      if (!keepEntry) {
        delete rest.catalogueEntryId;
        delete rest.standardDescription;
      }
      next = { ...(rest as BillLine), category: parsed.category, matchStatus: "family" };
      break;
    }
    case "serviceDate":
      next = { ...next, serviceDate: confirmedValue(next.serviceDate, parsed.date, newValue) };
      break;
    case "quantity":
      next = { ...next, quantity: confirmedValue(next.quantity, parsed.quantity, newValue) };
      break;
    default:
      next = {
        ...next,
        [parsed.field]: confirmedValue(next[parsed.field], parsed.paise, newValue),
      };
  }
  return next;
}
