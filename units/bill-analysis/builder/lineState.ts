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
import { PAISE_BOUND } from "@/contracts/server/money/policy";
import { formatAmount } from "@/units/bill-analysis/parse/amounts";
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

/** One field holding a line, and whether it has a value the family can simply confirm (CN-FU8). */
export interface HeldField {
  readonly field:
    | "description"
    | "serviceDate"
    | "quantity"
    | "unitRate"
    | "grossAmount"
    | "discount"
    | "tax"
    | "netAmount"
    | "mrp";
  readonly needsValue: boolean;
}

/**
 * The fields that hold a line to confirm (CN-FU8; family-ui Functional Design R-15), by the same
 * rules as `refreshLine`: the description while it is low (or empty) and unconfirmed, each value
 * while it is low and unconfirmed. `needsValue` is true when there is no value to confirm as read
 * (an empty description, or a value that did not parse or was ambiguous).
 */
export function heldFieldsOf(line: BillLine, settings: AnalysisSettings): HeldField[] {
  const out: HeldField[] = [];
  const text = (line.familyDescription ?? line.originalDescription).trim();
  const description: ValueRead<string> = {
    value: line.familyDescription ?? line.originalDescription,
    printed: line.originalDescription,
    confidence: line.descriptionConfidence,
    confirmed: line.descriptionConfirmed,
  };
  const lowDescription =
    text.length === 0 ? !description.confirmed : isLow(description, "text", settings);
  if (lowDescription) out.push({ field: "description", needsValue: text.length === 0 });
  const order: readonly HeldField["field"][] = [
    "serviceDate",
    "quantity",
    "unitRate",
    "grossAmount",
    "discount",
    "tax",
    "netAmount",
    "mrp",
  ];
  const values = new Map(valuesOf(line).map((v) => [v.field, v]));
  for (const field of order) {
    const v = values.get(field);
    if (v && isLow(v.value, v.kind, settings)) {
      out.push({ field, needsValue: v.value.value === undefined });
    }
  }
  return out;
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
      readonly field: "unitRate" | "grossAmount" | "discount" | "tax" | "netAmount" | "mrp";
      readonly paise: number;
    };

/** A whole number of paise as decimal text: digits only, with one leading minus allowed. */
const PAISE_TEXT = /^-?\d+$/;

/**
 * Parses a money correction as C1 sends it (CN-FU6, OQ-FU11; family-ui code generation Step 6): an
 * integer decimal string of paise ("184000" is Rs 1,840), never a printed amount. A minus is
 * allowed only for the net amount (a reversal or credit line, BR2.4); a discount is sent and stored
 * positive. The magnitude is at most PAISE_BOUND (BR2.3). Undefined when the text is anything else.
 */
export function parsePaiseText(text: string, signed: boolean): number | undefined {
  if (!PAISE_TEXT.test(text)) return undefined;
  if (text.startsWith("-") && !signed) return undefined;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || Math.abs(value) > PAISE_BOUND) return undefined;
  return value === 0 ? 0 : value;
}

/**
 * Parses a family's new value as the field's type (BR5.5): amounts as whole paise in decimal text
 * (CN-FU6; the net amount may be negative, a discount is stored positive), a date day first, a
 * quantity with at most three decimals, a category from the 21, a description as non-empty text.
 * Anything else is `VALIDATION_FAILED`, and nothing changes.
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
      const paise = parsePaiseText(newValue, field === "netAmount");
      return paise !== undefined ? ok({ field, paise }) : bad();
    }
  }
}

/**
 * A line value's current value as text, for `oldValue` and for comparing (BR5.6). Money is given as
 * whole paise in decimal text, the unit C1 corrections are sent in (CN-FU6), so a stored
 * correction's `oldValue` and `newValue` share one unit; an amount never read gives its printed text.
 */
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
      return value?.value !== undefined ? String(value.value) : (value?.printed ?? "");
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
        // A value with no printed text shows the amount as written, not the paise text sent.
        [parsed.field]: confirmedValue(
          next[parsed.field],
          parsed.paise,
          formatAmount(parsed.paise),
        ),
      };
  }
  return next;
}
