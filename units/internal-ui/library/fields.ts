import type { z } from "zod";
import { ANALYSIS_SETTING_DECLARATIONS } from "@/contracts/shared/library/analysisSettings";
import {
  CatalogueValue,
  LabellingValue,
  LISTS_WITH_UNIT,
  REFERENCE_VALUES,
} from "@/contracts/shared/library/values";
import {
  dayMonthYearToIso,
  isoToDayMonthYear,
  paiseToRupees,
  rupeesToPaise,
  toDecimal,
  toList,
  toWhole,
  toWord,
  type Converted,
} from "@/units/internal-ui/library/convert";

/*
 * The fields of an item's value, read from the browser-safe value schemas of CN-IU6 (internal-ui W6
 * step 1; security-design section 7; code-generation Step 21), so the one-item forms and the CSV
 * templates check against the definitions the API uses. A field holding money (its name names
 * paise, or the labelling threshold) is typed in rupees and sent in whole paise.
 */

/** How a field is typed in. */
export type FieldKind =
  "whole" | "decimal" | "paise" | "text" | "word" | "words" | "list" | "pairs" | "map" | "boolean";

/** One value field. */
export interface FieldSpec {
  readonly name: string;
  readonly kind: FieldKind;
  readonly optional: boolean;
  /** The listed words of a `word` or `words` field. */
  readonly options?: readonly string[];
  /** The two part names of a `pairs` field, such as `hospital` and `code`. */
  readonly parts?: readonly [string, string];
  readonly min?: number;
  readonly max?: number;
}

type Def = {
  type: string;
  innerType?: ZodLike;
  element?: ZodLike;
  shape?: Record<string, ZodLike>;
  checks?: { _zod: { def: { check: string; value?: number; inclusive?: boolean } } }[];
};
type ZodLike = { def: Def; options?: readonly string[]; format?: string | null; shape?: unknown };

const isMoney = (name: string) => /paise/i.test(name) || name === "complexValueThreshold";

function bounds(schema: ZodLike): { min?: number; max?: number } {
  const out: { min?: number; max?: number } = {};
  for (const check of schema.def.checks ?? []) {
    const d = check._zod.def;
    if (d.check === "greater_than" && d.value !== undefined) out.min = d.value;
    if (d.check === "less_than" && d.value !== undefined) out.max = d.value;
  }
  return out;
}

/** The field of one schema entry. */
export function fieldOf(name: string, entry: ZodLike): FieldSpec {
  const optional = entry.def.type === "optional";
  const inner = optional && entry.def.innerType ? entry.def.innerType : entry;
  const base = { name, optional };
  switch (inner.def.type) {
    case "number": {
      const whole = inner.format === "safeint" || inner.format === "int32";
      const range = bounds(inner);
      if (isMoney(name)) return { ...base, kind: "paise", ...range };
      return { ...base, kind: whole ? "whole" : "decimal", ...range };
    }
    case "enum":
      return { ...base, kind: "word", options: [...(inner.options ?? [])] };
    case "boolean":
      return { ...base, kind: "boolean" };
    case "record":
      return { ...base, kind: "map" };
    case "array": {
      const element = inner.def.element;
      if (element?.def.type === "enum") {
        return { ...base, kind: "words", options: [...(element.options ?? [])] };
      }
      if (element?.def.type === "object" && element.def.shape) {
        const [a, b] = Object.keys(element.def.shape);
        return { ...base, kind: "pairs", parts: [a ?? "name", b ?? "code"] };
      }
      return { ...base, kind: "list" };
    }
    default:
      return { ...base, kind: "text" };
  }
}

/** The fields of an object schema, in its order. */
export function fieldsOfSchema(schema: z.ZodType): FieldSpec[] {
  const shape = (schema as unknown as { shape?: Record<string, ZodLike> }).shape;
  if (!shape) return [];
  return Object.entries(shape).map(([name, entry]) => fieldOf(name, entry));
}

/** The value fields of a reference list; for `analysis-setting`, of the setting `itemKey`. */
export function referenceFields(list: string, itemKey?: string): FieldSpec[] {
  if (list === "analysis-setting") {
    const declaration = ANALYSIS_SETTING_DECLARATIONS.find((d) => d.key === itemKey);
    if (!declaration) return [{ name: "value", kind: "text", optional: false }];
    if (declaration.key === "dayConvention") {
      return [
        { name: "value", kind: "word", optional: false, options: ["calendar-days-inclusive"] },
      ];
    }
    const kind: FieldKind =
      declaration.type === "whole-number"
        ? "whole"
        : declaration.type === "decimal"
          ? "decimal"
          : declaration.type === "paise"
            ? "paise"
            : "text";
    return [
      {
        name: "value",
        kind,
        optional: false,
        ...(declaration.min !== undefined ? { min: declaration.min } : {}),
        ...(declaration.max !== undefined ? { max: declaration.max } : {}),
      },
    ];
  }
  const schema = (REFERENCE_VALUES as Record<string, z.ZodType | undefined>)[list];
  return schema ? fieldsOfSchema(schema) : [];
}

/** Whether a reference list needs a unit (BR1.8). */
export function needsUnit(list: string): boolean {
  return LISTS_WITH_UNIT.has(list);
}

/** The catalogue entry's value fields. */
export const CATALOGUE_FIELDS: readonly FieldSpec[] = Object.freeze(fieldsOfSchema(CatalogueValue));

/** The labelling settings' value fields. */
export const LABELLING_FIELDS: readonly FieldSpec[] = Object.freeze(fieldsOfSchema(LabellingValue));

/**
 * One field's typed value from its text. Empty text is `undefined` for an optional field and
 * `required` otherwise; list kinds split on `listSeparator` (a line break in forms, `;` in CSV).
 */
export function convertField(
  spec: FieldSpec,
  text: string,
  listSeparator: string | RegExp = /\r?\n/,
): Converted<unknown> {
  const empty = text.trim() === "";
  if (empty && spec.kind !== "boolean") {
    if (spec.optional) return { ok: true, value: undefined };
    if (spec.kind === "list" || spec.kind === "words" || spec.kind === "pairs") {
      return { ok: true, value: [] };
    }
    if (spec.kind === "map") return { ok: true, value: {} };
    return { ok: false, reason: "required" };
  }
  switch (spec.kind) {
    case "whole":
      return toWhole(text, spec.min, spec.max);
    case "decimal":
      return toDecimal(text, spec.min, spec.max);
    case "paise": {
      const paise = rupeesToPaise(text);
      if (!paise.ok) return paise;
      if (
        (spec.min !== undefined && paise.value < spec.min) ||
        (spec.max !== undefined && paise.value > spec.max)
      ) {
        return { ok: false, reason: "value" };
      }
      return paise;
    }
    case "word":
      return toWord(text, spec.options ?? []);
    case "boolean": {
      const word = text.trim().toLowerCase();
      if (word === "true" || word === "yes") return { ok: true, value: true };
      if (word === "false" || word === "no" || word === "") return { ok: true, value: false };
      return { ok: false, reason: "word" };
    }
    case "words": {
      const words = toList(text, listSeparator);
      const bad = words.find((w) => !(spec.options ?? []).includes(w));
      return bad === undefined ? { ok: true, value: words } : { ok: false, reason: "word" };
    }
    case "list":
      return { ok: true, value: toList(text, listSeparator) };
    case "pairs": {
      const [a, b] = spec.parts ?? ["name", "code"];
      const pairs = toList(text, listSeparator).map((line) => line.split("|").map((p) => p.trim()));
      if (pairs.some((p) => p.length !== 2 || p[0] === "" || p[1] === "")) {
        return { ok: false, reason: "value" };
      }
      return { ok: true, value: pairs.map(([x, y]) => ({ [a]: x, [b]: y })) };
    }
    case "map": {
      const entries = toList(text, listSeparator).map((line) => {
        const at = line.indexOf(":");
        return at > 0 ? [line.slice(0, at).trim(), line.slice(at + 1).trim()] : undefined;
      });
      if (entries.some((e) => e === undefined || e[0] === "" || e[1] === "")) {
        return { ok: false, reason: "value" };
      }
      return { ok: true, value: Object.fromEntries(entries as [string, string][]) };
    }
    default:
      return { ok: true, value: text.trim() };
  }
}

/** One field's starting text from a stored value (the reverse of `convertField` for forms). */
export function fieldText(spec: FieldSpec, value: unknown): string {
  if (value === undefined || value === null) return "";
  switch (spec.kind) {
    case "paise":
      return typeof value === "number" ? paiseToRupees(value) : "";
    case "boolean":
      return value === true ? "true" : "false";
    case "words":
    case "list":
      return Array.isArray(value) ? value.map(String).join("\n") : "";
    case "pairs": {
      const [a, b] = spec.parts ?? ["name", "code"];
      return Array.isArray(value)
        ? value
            .map(
              (p) =>
                `${String((p as Record<string, unknown>)[a])} | ${String((p as Record<string, unknown>)[b])}`,
            )
            .join("\n")
        : "";
    }
    case "map":
      return typeof value === "object"
        ? Object.entries(value as Record<string, unknown>)
            .map(([k, v]) => `${k}: ${String(v)}`)
            .join("\n")
        : "";
    default:
      return String(value);
  }
}

/** A date field's text for display and its ISO value: re-exported for the forms. */
export { dayMonthYearToIso, isoToDayMonthYear };
