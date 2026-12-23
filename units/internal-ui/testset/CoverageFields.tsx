"use client";

import { useId } from "react";
import {
  BILL_TYPES,
  CAPTURE_QUALITIES,
  TEST_BILL_FORMATS,
} from "@/contracts/shared/testSet/testSet";
import { Input } from "@/components/ui/input";
import type { CoverageForm, Problems } from "@/units/internal-ui/testset/addBill";
import { t, type TextKey } from "@/text/catalogue";

/*
 * The seven coverage labels of a test bill (internal-ui W11 step 1, W14; test-set-quality BR1.4;
 * code-generation Steps 32 and 38): format, capture quality, State, hospital type, procedure, bill
 * type and discharge summary, from the shared lists. Each field shows its own problem next to it.
 */
const SELECT =
  "min-h-11 w-full max-w-sm rounded-lg border border-border-input bg-background px-3 text-foreground aria-invalid:border-destructive";

function FieldProblem({ id, problem }: { readonly id: string; readonly problem?: TextKey }) {
  return problem ? (
    <p id={id} className="text-sm font-medium text-destructive" data-testid="field-problem">
      {t(problem)}
    </p>
  ) : null;
}

export function CoverageFields({
  value,
  onChange,
  problems,
  disabled = false,
}: {
  readonly value: CoverageForm;
  readonly onChange: (next: CoverageForm) => void;
  readonly problems: Problems;
  readonly disabled?: boolean;
}) {
  const base = useId();
  const set = <K extends keyof CoverageForm>(key: K, next: CoverageForm[K]) =>
    onChange({ ...value, [key]: next });
  const select = (
    key: "documentFormat" | "captureQuality" | "billType" | "hasDischargeSummary",
    label: TextKey,
    options: readonly { value: string; text: string }[],
  ) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`${base}-${key}`} className="font-medium">
        {t(label)}
      </label>
      <select
        id={`${base}-${key}`}
        className={SELECT}
        value={value[key]}
        disabled={disabled}
        aria-invalid={problems[key] ? true : undefined}
        aria-describedby={problems[key] ? `${base}-${key}-problem` : undefined}
        onChange={(e) => set(key, e.target.value as never)}
      >
        <option value="">{t("internal.add.choose")}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.text}
          </option>
        ))}
      </select>
      <FieldProblem id={`${base}-${key}-problem`} problem={problems[key]} />
    </div>
  );
  const text = (key: "indianState" | "hospitalType" | "procedureType", label: TextKey) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`${base}-${key}`} className="font-medium">
        {t(label)}
      </label>
      <Input
        id={`${base}-${key}`}
        value={value[key]}
        disabled={disabled}
        maxLength={64}
        aria-invalid={problems[key] ? true : undefined}
        aria-describedby={`${base}-label-hint${problems[key] ? ` ${base}-${key}-problem` : ""}`}
        className="max-w-sm"
        onChange={(e) => set(key, e.target.value)}
      />
      <FieldProblem id={`${base}-${key}-problem`} problem={problems[key]} />
    </div>
  );
  return (
    <fieldset className="flex flex-col gap-3" data-testid="coverage-fields">
      <legend className="text-lg font-semibold">{t("internal.add.coverage")}</legend>
      <p id={`${base}-label-hint`} className="text-sm text-muted-foreground">
        {t("internal.add.label-hint")}
      </p>
      {select(
        "documentFormat",
        "internal.add.format",
        TEST_BILL_FORMATS.map((f) => ({ value: f, text: f })),
      )}
      {select(
        "captureQuality",
        "internal.add.quality",
        CAPTURE_QUALITIES.map((q) => ({ value: q, text: q })),
      )}
      <p className="text-sm text-muted-foreground">{t("internal.add.quality-hint")}</p>
      {text("indianState", "internal.add.indian-state")}
      {text("hospitalType", "internal.add.hospital-type")}
      {text("procedureType", "internal.add.procedure")}
      {select(
        "billType",
        "internal.add.bill-type",
        BILL_TYPES.map((b) => ({ value: b, text: b })),
      )}
      {select("hasDischargeSummary", "internal.add.discharge", [
        { value: "yes", text: t("internal.yes") },
        { value: "no", text: t("internal.no") },
      ])}
    </fieldset>
  );
}

export { FieldProblem };
