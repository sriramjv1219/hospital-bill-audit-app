"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/text/catalogue";

/*
 * The reason a staff action carries (internal-ui code-generation Step 17): a labelled textarea with
 * its hint, required, at most 2,000 characters as the API takes. The count is announced politely.
 */
export const REASON_MAX = 2_000;

export function ReasonField({
  value,
  onChange,
  invalid = false,
  name = "reason",
  disabled = false,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly invalid?: boolean;
  readonly name?: string;
  readonly disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{t("internal.reason.label")}</Label>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {t("internal.reason.hint")}
      </p>
      <Textarea
        id={id}
        name={name}
        required
        maxLength={REASON_MAX}
        aria-describedby={`${id}-hint ${id}-count`}
        aria-invalid={invalid || undefined}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value.slice(0, REASON_MAX))}
      />
      <p id={`${id}-count`} aria-live="polite" className="text-sm text-muted-foreground">
        {value.length} / {REASON_MAX}
      </p>
    </div>
  );
}
