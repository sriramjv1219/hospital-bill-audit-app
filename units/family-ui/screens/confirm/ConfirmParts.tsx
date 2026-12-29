"use client";
// The parts of M5 (W14 steps 2 to 5; BR6.1, BR6.9; frontend-components M5): a text field of the
// stay, a held line with "This is right" and its inputs, and the lines that could not be read.
// Each part calls back to the screen, which owns every call.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LineView } from "@/contracts/types/shapes";
import { t, tf, type TextKey } from "@/text/catalogue";
import { FieldError } from "@/units/family-ui/parts/FieldError";
import { Money } from "@/units/family-ui/parts/Money";
import { shownPaise } from "@/units/family-ui/lines/money";
import { isoToDdmmyyyy } from "@/units/family-ui/lines/dates";
import { confirmable, heldFields, inputStart, readValue, type HeldField } from "./lineAnswers";

/** A labelled text field with its hints and error (BR6.1, BR10.3). */
export function TextRow({
  id,
  label,
  value,
  onChange,
  hint,
  notes,
  error,
  testId,
  inputMode,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint?: string;
  readonly notes?: readonly { readonly text: string; readonly testId: string }[];
  readonly error?: string;
  readonly testId: string;
  readonly inputMode?: "text" | "numeric" | "decimal";
}) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const described = [hint ? hintId : undefined, error ? errorId : undefined]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="mt-4">
      <label htmlFor={id} className="block font-semibold">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {(notes ?? []).map((note) => (
        <p key={note.testId} className="text-sm" data-testid={note.testId}>
          {note.text}
        </p>
      ))}
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={described || undefined}
        inputMode={inputMode}
        className="mt-1"
        data-testid={testId}
      />
      <FieldError id={errorId} text={error} />
    </div>
  );
}

const FIELD_LABEL: Record<HeldField, TextKey> = {
  description: "family.lines.description",
  serviceDate: "family.lines.date",
  quantity: "family.lines.quantity",
  unitRate: "family.lines.rate",
  grossAmount: "family.lines.gross",
  discount: "family.lines.discount",
  tax: "family.lines.tax",
  netAmount: "family.lines.amount",
  mrp: "family.lines.mrp",
};

/** The name of a held field in "We weren't sure about: …" (BR6.9). */
export function heldNames(line: LineView): string {
  return heldFields(line)
    .map(({ field }) => t(`family.confirm.field.${field}`))
    .join(", ");
}

/** A value as the family reads it: money as ₹ with lakh grouping, a date as DD/MM/YYYY. */
function ShownValue({ line, field }: { readonly line: LineView; readonly field: HeldField }) {
  const value = readValue(line, field);
  if (value === undefined || field === "description") return null;
  if (field === "serviceDate") return <span>{isoToDdmmyyyy(value)}</span>;
  if (field === "quantity") return <span>{value}</span>;
  const paise = shownPaise(value);
  return paise === undefined ? <span>{value}</span> : <Money paise={paise} />;
}

/** The props of one held line. */
export interface HeldLineProps {
  readonly line: LineView;
  readonly busy: boolean;
  readonly confirmed: boolean;
  readonly problems: Partial<Record<HeldField, TextKey>>;
  readonly error?: string;
  readonly onAnswer: (line: LineView, typed: Partial<Record<HeldField, string>>) => void;
}

/**
 * One line from `toConfirm` (W14 step 4): its page, its text as read and "We weren't sure about:
 * <fields>". A held field whose value was read starts with that value and "This is right" sends
 * it; a field that could not be read shows "As printed: …" and an empty input.
 */
export function HeldLine({ line, busy, confirmed, problems, error, onAnswer }: HeldLineProps) {
  const fields = heldFields(line);
  const [typed, setTyped] = useState<Partial<Record<HeldField, string>>>({});
  const allRead = fields.every(({ field, needsValue }) => confirmable(line, field, needsValue));
  const unchanged = fields.every(
    ({ field, needsValue }) =>
      typed[field] === undefined || typed[field] === inputStart(line, field, needsValue),
  );
  return (
    <li className="card" data-testid="confirm-line" data-line-id={line.lineId}>
      <p className="text-sm text-muted-foreground">
        {tf("family.confirm.line-page", { page: line.sourcePage })}
      </p>
      <p className="mt-1 break-words font-semibold" data-testid="confirm-line-text">
        {line.originalDescription}
      </p>
      <p className="mt-1" data-testid="confirm-line-held">
        {tf("family.confirm.held-by", { fields: heldNames(line) })}
      </p>
      {confirmed ? (
        <p className="mt-2 font-semibold" role="status" data-testid="confirm-line-confirmed">
          {t("family.confirm.confirmed")}
        </p>
      ) : (
        <>
          {fields.map(({ field, needsValue }) => {
            const id = `confirm-${line.lineId}-${field}`;
            const read = readValue(line, field);
            const canConfirm = confirmable(line, field, needsValue);
            return (
              <div key={field}>
                {canConfirm && field !== "description" ? (
                  <p className="mt-2" data-testid={`confirm-line-value-${field}`}>
                    <ShownValue line={line} field={field} />
                  </p>
                ) : null}
                <TextRow
                  id={id}
                  label={t(FIELD_LABEL[field])}
                  hint={field === "serviceDate" ? t("family.confirm.date-hint") : undefined}
                  notes={
                    !canConfirm && read
                      ? [
                          {
                            text: tf("family.confirm.as-printed", { value: read }),
                            testId: `confirm-line-as-printed-${field}`,
                          },
                        ]
                      : undefined
                  }
                  value={typed[field] ?? inputStart(line, field, needsValue)}
                  onChange={(value) => setTyped((now) => ({ ...now, [field]: value }))}
                  error={problems[field] ? t(problems[field]) : undefined}
                  inputMode={
                    field === "description" || field === "serviceDate" ? "text" : "decimal"
                  }
                  testId={`confirm-line-input-${field}`}
                />
              </div>
            );
          })}
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => (busy ? undefined : onAnswer(line, typed))}
            aria-disabled={busy ? true : undefined}
            data-testid="confirm-line-right"
          >
            {allRead && unchanged ? t("family.confirm.this-is-right") : t("family.lines.save")}
          </Button>
          <FieldError id={`confirm-${line.lineId}-error`} text={error} />
        </>
      )}
    </li>
  );
}

/** "Could not be read (N)" with "Leave it out" (W14 step 5; OQ-FU4); absent when empty. */
export function UnreadLines({
  lines,
}: {
  readonly lines: readonly { readonly sourcePage: number; readonly reason: string }[];
}) {
  const [left, setLeft] = useState<ReadonlySet<number>>(() => new Set());
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby="confirm-unread-heading" className="mt-6" data-testid="confirm-unread">
      <h2 id="confirm-unread-heading" className="text-lg font-semibold">
        {tf("family.confirm.unread-heading", { count: lines.length })}
      </h2>
      <ul className="mt-2 space-y-2">
        {lines.map((line, i) => (
          <li key={`${line.sourcePage}-${i}`} className="card" data-testid="confirm-unread-line">
            <p>{tf("family.confirm.line-page", { page: line.sourcePage })}</p>
            <p className="text-sm">{line.reason}</p>
            {left.has(i) ? null : (
              <Button
                variant="secondary"
                className="mt-2"
                onClick={() => setLeft((now) => new Set(now).add(i))}
                data-testid="confirm-unread-leave"
              >
                {t("family.confirm.leave-out")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
