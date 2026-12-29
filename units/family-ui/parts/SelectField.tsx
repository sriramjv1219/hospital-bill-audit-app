"use client";
// A drop-down (frontend-components section 3): a native select with its label, used for the
// rating reason. The first option is the empty "Choose…", so nothing is pre-selected.
import { t } from "@/text/catalogue";

/** One option of a drop-down. */
export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

/** The props of a drop-down. */
export interface SelectFieldProps {
  readonly id: string;
  readonly label: string;
  readonly options: readonly SelectOption[];
  readonly value?: string;
  readonly onChange: (value: string | undefined) => void;
  readonly testId?: string;
}

/** A labelled native drop-down at least 44 px tall. */
export function SelectField({ id, label, options, value, onChange, testId }: SelectFieldProps) {
  return (
    <div className="mt-4">
      <label htmlFor={id} className="block font-semibold">
        {label}
      </label>
      <select
        id={id}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
        className="field-input mt-1 w-full"
        data-testid={testId}
      >
        <option value="">{t("family.finding.reason-choose")}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
