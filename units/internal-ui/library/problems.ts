import { PROVENANCE_FIELDS } from "@/contracts/shared/library/values";
import type { ConvertReason } from "@/units/internal-ui/library/convert";
import { hasText, t, tf, type TextKey } from "@/text/catalogue";

/*
 * Where an API problem points, and its words (internal-ui W4, W6 step 5; security-design section 7,
 * R-10; code-generation Steps 21 and 22). A problem is `{ position?, key?, field?, reason? }`; the
 * server's reason is never shown: a missing field is "required", anything else "not accepted".
 */

/** One problem as the API lists it. */
export interface ApiProblem {
  readonly position?: number;
  readonly key?: string;
  readonly field?: string;
  readonly reason?: string;
}

/** The problems of a refusal, keeping only well-formed entries. */
export function problemsOf(problems: readonly Record<string, unknown>[] | undefined): ApiProblem[] {
  return (problems ?? []).flatMap((p) => {
    if (typeof p !== "object" || p === null) return [];
    return [
      {
        ...(typeof p.position === "number" && Number.isInteger(p.position) && p.position >= 0
          ? { position: p.position }
          : {}),
        ...(typeof p.key === "string" ? { key: p.key } : {}),
        ...(typeof p.field === "string" ? { field: p.field } : {}),
        ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
      },
    ];
  });
}

const SAME_NAME: ReadonlySet<string> = new Set([
  "unit",
  "beforeRevision",
  "endOn",
  "operation",
  ...PROVENANCE_FIELDS,
]);

/**
 * The CSV column of a problem's field (security-design section 7): `entry.` removed; `value.<name>…`
 * is `<name>`; a bare `value` is `value` in the analysis-setting list and the line elsewhere;
 * `targetKey` is `itemKey`; the edit's own fields keep their names; anything else, `after`
 * included, names the line only (undefined).
 */
export function problemColumn(field: string | undefined, list: string): string | undefined {
  if (field === undefined) return undefined;
  const f = field.startsWith("entry.") ? field.slice(6) : field;
  if (f.startsWith("value.")) return f.slice(6).split(/[.[]/)[0] || undefined;
  if (f === "value") return list === "analysis-setting" ? "value" : undefined;
  if (f === "targetKey") return "itemKey";
  if (SAME_NAME.has(f)) return f;
  return undefined;
}

/**
 * The form input of a problem's field: as `problemColumn` for a reference item (nested `after`);
 * for a flat `after`, the field's first segment (`synonyms.3` is `synonyms`).
 */
export function problemInput(
  field: string | undefined,
  options: { readonly flat: boolean; readonly list?: string },
): string | undefined {
  if (field === undefined) return undefined;
  if (!options.flat) return problemColumn(field, options.list ?? "");
  const f = field.startsWith("entry.") ? field.slice(6) : field;
  if (f === "targetKey") return "itemKey";
  if (f === "after" || f === "") return undefined;
  return f.split(/[.[]/)[0] || undefined;
}

/** A problem reason in words: the server's text is never shown. */
export function problemReasonText(reason: string | undefined): string {
  return reason === "missing" || reason === "required"
    ? t("internal.csv.reason.required")
    : t("internal.csv.reason.value");
}

/** A conversion reason in words, as in "Line 4, column rate: must be a number". */
export function convertReasonText(reason: ConvertReason): string {
  const key = `internal.csv.reason.${reason}`;
  return hasText(key) ? t(key as TextKey) : t("internal.csv.reason.value");
}

const PROVENANCE_LABEL: Readonly<Record<string, TextKey>> = {
  source: "internal.field.source",
  effectiveFrom: "internal.field.effective-from",
  owner: "internal.field.owner",
  reviewDate: "internal.field.review-date",
  unit: "internal.field.unit",
  endOn: "internal.field.end-on",
  itemKey: "internal.form.key",
  operation: "internal.field.operation",
  beforeRevision: "internal.field.version",
};

/**
 * A field's label: the provenance and edit fields from the catalogue; a value field's own name in
 * words (`ceilingPaisePerUnit` is "Ceiling per unit (₹)"), since the value schemas name them.
 */
export function fieldLabel(name: string): string {
  const key = PROVENANCE_LABEL[name];
  if (key) return t(key);
  const money = /paise/i.test(name) || name === "complexValueThreshold";
  const words = name
    .replace(/Paise/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return money ? `${label} (₹)` : label;
}

/** A field's error line in words, as "Review date is required." */
export function fieldProblemText(name: string, reason: ConvertReason): string {
  const field = fieldLabel(name);
  switch (reason) {
    case "required":
      return tf("internal.form.required", { field });
    case "number":
      return tf("internal.form.bad-number", { field });
    case "whole":
      return tf("internal.form.bad-whole", { field });
    case "rupees":
      return tf("internal.form.bad-rupees", { field });
    case "date":
      return tf("internal.form.bad-date", { field });
    case "review-before":
      return t("internal.form.review-before");
    default:
      return tf("internal.form.bad-value", { field });
  }
}
