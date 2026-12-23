"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/text/catalogue";

/*
 * The reason a staff action carries (internal-ui code-generation Steps 17 and 20; BR3.1, BR3.4): a
 * labelled textarea with its hint, required, 1 to 300 characters as the API takes for a switch and a
 * self-approval. The count is announced politely.
 */
export const REASON_MAX = 300;

export function ReasonField({
  value,
  onChange,
  invalid = false,
  name = "reason",
  disabled = false,
  label = t("internal.reason.label"),
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly invalid?: boolean;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly label?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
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
