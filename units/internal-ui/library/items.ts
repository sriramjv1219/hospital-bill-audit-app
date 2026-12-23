import { fieldText, type FieldSpec } from "@/units/internal-ui/library/fields";
import { fieldLabel } from "@/units/internal-ui/library/problems";
import type { ItemStart } from "@/units/internal-ui/library/OneItemForm";

/*
 * The stored rows of the library lists as the item pages draw them (internal-ui W6; code-generation
 * Steps 21 and 23). The API answers each item's latest revision as `{ itemKey, revision, ended,
 * value, source, effectiveFrom, owner, reviewDate }`; for a reference item `value` is
 * `{ value, unit? }` and `itemKey` is `<list>/<key>`. Anything not in that shape is left out.
 */

/** One stored item. */
export interface ItemRow {
  readonly itemKey: string;
  /** The key without its `<list>/` part. */
  readonly key: string;
  readonly revision: number;
  readonly ended: boolean;
  /** The value fields: for a reference item, the inner `value`. */
  readonly value: Readonly<Record<string, unknown>>;
  readonly unit?: string;
  readonly source: string;
  readonly effectiveFrom: string;
  readonly owner: string;
  readonly reviewDate: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** One API row as an item; `nested` for reference items. Undefined when it is not an item row. */
export function toItemRow(raw: unknown, nested: boolean): ItemRow | undefined {
  const r = record(raw);
  const itemKey = text(r.itemKey);
  if (itemKey === "" || typeof r.revision !== "number") return undefined;
  const outer = record(r.value);
  const value = nested ? record(outer.value) : outer;
  const unit = nested ? text(outer.unit) : "";
  const slash = itemKey.indexOf("/");
  return {
    itemKey,
    key: nested && slash >= 0 ? itemKey.slice(slash + 1) : itemKey,
    revision: r.revision,
    ended: r.ended === true,
    value,
    ...(unit !== "" ? { unit } : {}),
    source: text(r.source),
    effectiveFrom: text(r.effectiveFrom),
    owner: text(r.owner),
    reviewDate: text(r.reviewDate),
  };
}

/** The rows of a list answer still in the library. */
export function itemRowsOf(answer: unknown, nested: boolean): ItemRow[] {
  const rows = record(answer).rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((raw) => {
    const row = toItemRow(raw, nested);
    return row && !row.ended ? [row] : [];
  });
}

/** The cursor of the next page, if the answer has one. */
export function nextOf(answer: unknown): string | undefined {
  const next = record(answer).next;
  return typeof next === "string" && next !== "" ? next : undefined;
}

/** A short line of an item's values, as "Rate: 0.18; Name: Gauze". At most 160 characters. */
export function valueSummary(
  fields: readonly FieldSpec[],
  value: Readonly<Record<string, unknown>>,
): string {
  const parts = fields
    .filter((f) => value[f.name] !== undefined)
    .map((f) => `${fieldLabel(f.name)}: ${fieldText(f, value[f.name]).replace(/\n/g, ", ")}`);
  const line = parts.join("; ");
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}

/** The form's starting values for a stored item. */
export function itemStart(row: ItemRow): ItemStart {
  return {
    itemKey: row.key,
    revision: row.revision,
    value: row.value,
    ...(row.unit !== undefined ? { unit: row.unit } : {}),
    source: row.source,
    effectiveFrom: row.effectiveFrom,
    owner: row.owner,
    reviewDate: row.reviewDate,
  };
}
