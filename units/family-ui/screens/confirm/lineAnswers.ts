// The answers to a held line on M5 (W14 step 4; BR6.3, BR6.9; S15a, S33). Each held field is sent
// as one `PATCH /lines/{lineId}` in a fixed order, with the value as read ("This is right") or the
// family's typed value. Money is whole paise end to end: "1840.00" as read is sent as "184000".
import type { LineView } from "@/contracts/types/shapes";
import type { TextKey } from "@/text/catalogue";
import { HELD_FIELDS } from "@/units/family-ui/api/guards";
import { ddmmyyyyToIso, isoToDdmmyyyy, parseQuantity } from "@/units/family-ui/lines/dates";
import {
  isMoneyField,
  isSignedField,
  parseAmount,
  shownToPaise,
} from "@/units/family-ui/lines/money";

export type HeldField = (typeof HELD_FIELDS)[number];

/** The longest line text `PATCH /lines` takes (C1 LineCorrection). */
export const MAX_DESCRIPTION = 500;

/** The held fields of a line in the order they are sent (BR6.9). */
export function heldFields(line: LineView): { field: HeldField; needsValue: boolean }[] {
  const held = line.heldBy ?? [];
  return HELD_FIELDS.flatMap((field) => {
    const entry = held.find((h) => h.field === field);
    return entry ? [{ field, needsValue: entry.needsValue }] : [];
  });
}

/** The value of a field as `GET /lines` gives it, or undefined when the line has none. */
export function readValue(line: LineView, field: HeldField): string | undefined {
  return field === "description" ? line.originalDescription : line[field]?.value;
}

/**
 * The value "This is right" sends for a field, or undefined when it cannot be confirmed as read
 * (no value, a value not in the shown form, or a line text over 500 characters).
 */
export function asReadAnswer(line: LineView, field: HeldField): string | undefined {
  const value = readValue(line, field);
  if (value === undefined || value.trim() === "") return undefined;
  if (field === "description") return value.length <= MAX_DESCRIPTION ? value : undefined;
  if (field === "serviceDate") return ddmmyyyyToIso(isoToDdmmyyyy(value));
  if (field === "quantity") return parseQuantity(value);
  return shownToPaise(value);
}

/** True when the field is confirmed with "This is right" rather than typed (BR6.9). */
export function confirmable(line: LineView, field: HeldField, needsValue: boolean): boolean {
  return !needsValue && asReadAnswer(line, field) !== undefined;
}

/** The text an input of a field starts with: the value as the family reads it, or empty. */
export function inputStart(line: LineView, field: HeldField, needsValue: boolean): string {
  if (!confirmable(line, field, needsValue)) return "";
  const value = readValue(line, field) ?? "";
  return field === "serviceDate" ? isoToDdmmyyyy(value) : value;
}

/** The text an input of a field must hold to be sent, or the problem to show under it. */
export function typedAnswer(
  field: HeldField,
  text: string,
): { readonly value: string } | { readonly problem: TextKey } {
  const trimmed = text.trim();
  if (field === "description") {
    if (trimmed === "") return { problem: "family.confirm.need-description" };
    if (trimmed.length > MAX_DESCRIPTION) return { problem: "family.confirm.too-long" };
    return { value: trimmed };
  }
  if (field === "serviceDate") {
    const iso = ddmmyyyyToIso(trimmed);
    return iso ? { value: iso } : { problem: "family.confirm.need-date" };
  }
  if (field === "quantity") {
    const quantity = parseQuantity(trimmed);
    return quantity ? { value: quantity } : { problem: "family.lines.need-number" };
  }
  const paise = isMoneyField(field)
    ? parseAmount(trimmed, { signed: isSignedField(field) })
    : undefined;
  return paise ? { value: paise } : { problem: "family.lines.need-number" };
}

/**
 * What each held field of a line sends: the value as read when the input still shows it, else the
 * typed value; a problem stops the line and nothing is sent (BR6.3).
 */
export function lineAnswers(
  line: LineView,
  typed: Readonly<Partial<Record<HeldField, string>>>,
):
  | { readonly answers: { field: HeldField; newValue: string }[] }
  | { readonly problems: Partial<Record<HeldField, TextKey>> } {
  const answers: { field: HeldField; newValue: string }[] = [];
  const problems: Partial<Record<HeldField, TextKey>> = {};
  for (const { field, needsValue } of heldFields(line)) {
    const start = inputStart(line, field, needsValue);
    const text = typed[field] ?? start;
    if (confirmable(line, field, needsValue) && text === start) {
      answers.push({ field, newValue: asReadAnswer(line, field)! });
      continue;
    }
    const answer = typedAnswer(field, text);
    if ("problem" in answer) problems[field] = answer.problem;
    else answers.push({ field, newValue: answer.value });
  }
  return Object.keys(problems).length > 0 ? { problems } : { answers };
}
