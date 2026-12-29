"use client";
// A tick box with its label (frontend-components section 3): never pre-ticked by the screen; an
// error is linked through `aria-describedby` (BR10.3).
import { FieldError } from "./FieldError";

/** The props of a tick box. */
export interface CheckFieldProps {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly error?: string;
  readonly onChange: (checked: boolean) => void;
  readonly testId?: string;
}

/** A labelled tick box at least 44 px tall. */
export function CheckField({ id, label, checked, error, onChange, testId }: CheckFieldProps) {
  const errorId = `${id}-error`;
  return (
    <div className="mt-4">
      <label htmlFor={id} className="flex min-h-11 items-center gap-3">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="size-5"
          data-testid={testId}
        />
        <span>{label}</span>
      </label>
      <FieldError id={errorId} text={error} />
    </div>
  );
}
