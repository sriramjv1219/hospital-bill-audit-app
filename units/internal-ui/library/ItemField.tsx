"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { FieldSpec } from "@/units/internal-ui/library/fields";
import { fieldLabel } from "@/units/internal-ui/library/problems";
import { t } from "@/text/catalogue";

/*
 * One input of a one-item form, chosen by the field's kind (internal-ui W6 step 1; code-generation
 * Step 21): a text box, a list of lines, a native select, checkboxes or one checkbox. Its error is
 * named next to it and tied to it with `aria-describedby` (WCAG 3.3.1).
 */
const HINTS: Partial<Record<FieldSpec["kind"], Parameters<typeof t>[0]>> = {
  paise: "internal.form.rupees-hint",
  list: "internal.form.list-hint",
  pairs: "internal.form.pairs-hint",
  map: "internal.form.map-hint",
};

export function ItemField({
  id,
  spec,
  value,
  onChange,
  error,
  label = fieldLabel(spec.name),
  hint,
}: {
  readonly id: string;
  readonly spec: FieldSpec;
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly error?: string;
  readonly label?: string;
  readonly hint?: string;
}) {
  const hintText = hint ?? (HINTS[spec.kind] ? t(HINTS[spec.kind]!) : undefined);
  const describedBy = [hintText ? `${id}-hint` : "", error ? `${id}-error` : ""]
    .filter(Boolean)
    .join(" ");
  const common = {
    id,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy || undefined,
  } as const;
  let control: React.ReactNode;
  if (spec.kind === "word") {
    control = (
      <select
        {...common}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 max-w-full rounded-lg border border-border-input bg-background px-3"
      >
        <option value="">{spec.optional ? t("internal.form.none") : ""}</option>
        {(spec.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else if (spec.kind === "boolean") {
    return (
      <div className="flex flex-col gap-1" data-testid={`field-${spec.name}`}>
        <label className="flex min-h-11 items-center gap-2 font-medium">
          <input
            {...common}
            type="checkbox"
            checked={value === "true"}
            onChange={(e) => onChange(e.target.checked ? "true" : "false")}
            className="size-5"
          />
          {label}
        </label>
        {error ? (
          <p id={`${id}-error`} className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );
  } else if (spec.kind === "words") {
    const chosen = new Set(value.split("\n").filter(Boolean));
    return (
      <fieldset
        className="flex flex-col gap-1"
        data-testid={`field-${spec.name}`}
        {...(error ? { "aria-describedby": `${id}-error` } : {})}
      >
        <legend className="font-medium">{label}</legend>
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2">
          {(spec.options ?? []).map((o) => (
            <label key={o} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.has(o)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(o);
                  else next.delete(o);
                  onChange((spec.options ?? []).filter((x) => next.has(x)).join("\n"));
                }}
                className="size-5"
              />
              {o}
            </label>
          ))}
        </div>
        {error ? (
          <p id={`${id}-error`} className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </fieldset>
    );
  } else if (spec.kind === "list" || spec.kind === "pairs" || spec.kind === "map") {
    control = <Textarea {...common} value={value} onChange={(e) => onChange(e.target.value)} />;
  } else {
    control = (
      <Input
        {...common}
        inputMode={spec.kind === "text" ? undefined : "decimal"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1" data-testid={`field-${spec.name}`}>
      <Label htmlFor={id}>
        {label}
        {spec.optional ? "" : " *"}
      </Label>
      {hintText ? (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hintText}
        </p>
      ) : null}
      {control}
      {error ? (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
