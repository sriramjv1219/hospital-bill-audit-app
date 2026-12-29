"use client";
// A group of choices (frontend-components section 3): a native fieldset with a legend and radio
// inputs, never pre-selected. An error is linked through `aria-describedby` and marks the group
// `aria-invalid`. Each option is at least 44 px tall (BR10.4).
import { FieldError } from "./FieldError";

/** One choice: its value, its label and its test ID. */
export interface Choice {
  readonly value: string;
  readonly label: string;
  readonly testId?: string;
}

/** The props of a choice group. */
export interface ChoiceGroupProps {
  readonly name: string;
  readonly legend: string;
  readonly options: readonly Choice[];
  readonly value?: string;
  readonly error?: string;
  readonly onChange: (value: string) => void;
  readonly testId?: string;
}

/** A radio group with no option chosen until the family chooses one. */
export function ChoiceGroup({
  name,
  legend,
  options,
  value,
  error,
  onChange,
  testId,
}: ChoiceGroupProps) {
  const errorId = `${name}-error`;
  return (
    <fieldset
      className="mt-4"
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errorId : undefined}
      data-testid={testId}
    >
      <legend className="font-semibold">{legend}</legend>
      {options.map((o) => {
        const id = `${name}-${o.value}`;
        return (
          <label key={o.value} htmlFor={id} className="mt-2 flex min-h-11 items-center gap-3">
            <input
              id={id}
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="size-5"
              data-testid={o.testId}
            />
            <span>{o.label}</span>
          </label>
        );
      })}
      <FieldError id={errorId} text={error} />
    </fieldset>
  );
}
