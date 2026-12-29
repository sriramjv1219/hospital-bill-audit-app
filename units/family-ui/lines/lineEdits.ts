// What the line editor sends (W15 steps 3 and 5; BR6.3, BR6.6, BR6.9; FD R-16; S12, S15). Each
// changed field is one `PATCH /lines/{lineId}`, in the fixed field order, with money as whole paise
// through `parseAmount` (the family types "1,840", the body carries "184000") and dates as
// YYYY-MM-DD. Each answer also carries the value it replaced, in the same unit, for Undo. A line
// text over 500 characters opens with its first 500, which are saved as the family's own.
import type { LineView } from "@/contracts/types/shapes";
import type { TextKey } from "@/text/catalogue";
import { HELD_FIELDS } from "@/units/family-ui/api/guards";
import { isoToDdmmyyyy, parseQuantity } from "@/units/family-ui/lines/dates";
import { shownToPaise } from "@/units/family-ui/lines/money";
import {
  MAX_DESCRIPTION,
  typedAnswer,
  type HeldField,
} from "@/units/family-ui/screens/confirm/lineAnswers";

/** A field the editor can change (the C1 `LineCorrection` fields). */
export type EditField = HeldField;

/** The fields the editor always offers, then the ones it offers when the line has them (BR6.9). */
const ALWAYS: readonly EditField[] = [
  "description",
  "serviceDate",
  "quantity",
  "unitRate",
  "netAmount",
];
const WHEN_PRESENT: readonly EditField[] = ["grossAmount", "discount", "tax", "mrp"];

/** The editor's fields for a line, in the fixed order. */
export function editFields(line: LineView): EditField[] {
  const offered = new Set<EditField>([
    ...ALWAYS,
    ...WHEN_PRESENT.filter(
      (f) => line[f as "grossAmount" | "discount" | "tax" | "mrp"] !== undefined,
    ),
  ]);
  return HELD_FIELDS.filter((f) => offered.has(f));
}

/** The text each input starts with: the value as the family reads it, or empty. */
export function startValue(line: LineView, field: EditField): string {
  if (field === "description") return line.originalDescription.slice(0, MAX_DESCRIPTION);
  const value = line[field]?.value;
  if (value === undefined) return "";
  return field === "serviceDate" ? isoToDdmmyyyy(value) : value;
}

/**
 * The value a field holds now, in the unit `PATCH` takes, for Undo: the line text (only when it is
 * 500 characters or fewer), the ISO date, the quantity, or money in paise. Undefined when the line
 * has no such value or it cannot be sent back as it is.
 */
export function replacedValue(line: LineView, field: EditField): string | undefined {
  if (field === "description") {
    const text = line.originalDescription;
    return text.trim() !== "" && text.length <= MAX_DESCRIPTION ? text : undefined;
  }
  const value = line[field]?.value;
  if (value === undefined || value.trim() === "") return undefined;
  if (field === "serviceDate") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  if (field === "quantity") return parseQuantity(value);
  return shownToPaise(value);
}

/** One change to send: the field, its new value and the value it replaces (for Undo). */
export interface LineEdit {
  readonly field: EditField;
  readonly newValue: string;
  readonly replaced?: string;
}

/** True when the input still holds what it started with, so the field is not sent. */
function unchanged(line: LineView, field: EditField, text: string): boolean {
  if (field === "description") {
    // A long line text opens cut to 500 characters: saving keeps the cut text as the family's own.
    return text === line.originalDescription;
  }
  return text === startValue(line, field);
}

/**
 * The changes the editor sends for `typed`, or the problems to show (and nothing is sent). A field
 * the family did not touch is not sent; no change at all is an empty list.
 */
export function lineEdits(
  line: LineView,
  typed: Readonly<Partial<Record<EditField, string>>>,
): { readonly edits: LineEdit[] } | { readonly problems: Partial<Record<EditField, TextKey>> } {
  const edits: LineEdit[] = [];
  const problems: Partial<Record<EditField, TextKey>> = {};
  for (const field of editFields(line)) {
    const text = typed[field] ?? startValue(line, field);
    if (unchanged(line, field, text)) continue;
    const answer = typedAnswer(field, text);
    if ("problem" in answer) {
      problems[field] = answer.problem;
      continue;
    }
    const replaced = replacedValue(line, field);
    if (replaced === answer.value) continue;
    edits.push({ field, newValue: answer.value, ...(replaced ? { replaced } : {}) });
  }
  return Object.keys(problems).length > 0 ? { problems } : { edits };
}

/** What Undo sends: each replaced value back, in the fixed field order (BR6.6). */
export function undoEdits(replaced: Readonly<Record<string, string>> | undefined): LineEdit[] {
  if (!replaced) return [];
  return HELD_FIELDS.filter((f) => replaced[f] !== undefined).map((field) => ({
    field,
    newValue: replaced[field]!,
  }));
}
