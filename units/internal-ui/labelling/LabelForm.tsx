"use client";

import { memo, useEffect, useId, type Dispatch } from "react";
import { BILL_FEATURES, CELL_TEXT_MAX } from "@/contracts/shared/testSet/testSet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  labelledBillTemplate,
  type IssueState,
  type LabelAction,
  type LabelFormState,
  type LineState,
} from "@/units/internal-ui/labelling/labelState";
import { t, tf } from "@/text/catalogue";

/*
 * `LabelForm` (internal-ui W9 step 4; frontend-components LabelForm; NFR1.4; performance-design
 * section 3; code-generation Step 35 and Q4): the three parts of the label envelope, written by hand
 * from the contracts field lists. The page lines show one bill page at a time with page tabs; each
 * row is memoised on its own line object, so a keystroke redraws one row. Every value is typed by
 * the person; no field is filled from machine output (BR4.1, FR16.7). `onRowDraw` is told after each
 * row draw, for the one-row-per-keystroke test; the app does not pass it.
 */

const LineRow = memo(function LineRow({
  page,
  index,
  line,
  dispatch,
  disabled,
  onDraw,
}: {
  readonly page: number;
  readonly index: number;
  readonly line: LineState;
  readonly dispatch: Dispatch<LabelAction>;
  readonly disabled: boolean;
  readonly onDraw?: (() => void) | undefined;
}) {
  useEffect(() => {
    onDraw?.();
  });
  const base = useId();
  const n = index + 1;
  return (
    <li
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
      data-testid="label-line"
    >
      <p className="font-medium">{tf("internal.label.line", { n })}</p>
      {line.cells.map((cell, c) => (
        <div key={c} className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${base}-f${c}`} className="text-sm">
              {t("internal.label.cell-field-label")}
            </label>
            <Input
              id={`${base}-f${c}`}
              className="w-40"
              maxLength={64}
              value={cell.field}
              disabled={disabled}
              onChange={(e) =>
                dispatch({
                  type: "cell",
                  page,
                  line: index,
                  cell: c,
                  patch: { field: e.target.value },
                })
              }
            />
          </div>
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <label htmlFor={`${base}-t${c}`} className="text-sm">
              {t("internal.label.cell-text-label")}
            </label>
            <Input
              id={`${base}-t${c}`}
              maxLength={CELL_TEXT_MAX}
              value={cell.text}
              disabled={disabled}
              onChange={(e) =>
                dispatch({
                  type: "cell",
                  page,
                  line: index,
                  cell: c,
                  patch: { text: e.target.value },
                })
              }
            />
          </div>
          <Button
            variant="secondary"
            disabled={disabled}
            onClick={() => dispatch({ type: "remove-cell", page, line: index, cell: c })}
          >
            {t("internal.label.remove-cell")}
          </Button>
        </div>
      ))}
      <fieldset className="flex flex-wrap gap-3">
        <legend className="text-sm">{t("internal.label.features")}</legend>
        {BILL_FEATURES.map((feature) => (
          <label key={feature} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5"
              checked={line.features.includes(feature)}
              disabled={disabled}
              onChange={() => dispatch({ type: "feature", page, line: index, feature })}
            />
            {feature}
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => dispatch({ type: "add-cell", page, line: index })}
        >
          {t("internal.label.add-cell")}
        </Button>
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => dispatch({ type: "remove-line", page, line: index })}
        >
          {t("internal.label.remove-line")}
        </Button>
      </div>
    </li>
  );
});

const IssueRow = memo(function IssueRow({
  index,
  issue,
  dispatch,
  disabled,
}: {
  readonly index: number;
  readonly issue: IssueState;
  readonly dispatch: Dispatch<LabelAction>;
  readonly disabled: boolean;
}) {
  const base = useId();
  return (
    <li className="flex flex-wrap items-end gap-2" data-testid="label-issue">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${base}-c`} className="text-sm">
          {t("internal.label.issue-check")}
        </label>
        <Input
          id={`${base}-c`}
          className="w-56"
          maxLength={64}
          value={issue.checkId}
          disabled={disabled}
          onChange={(e) => dispatch({ type: "issue", index, patch: { checkId: e.target.value } })}
        />
      </div>
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <label htmlFor={`${base}-l`} className="text-sm">
          {t("internal.label.issue-lines")}
        </label>
        <Input
          id={`${base}-l`}
          value={issue.lines}
          disabled={disabled}
          onChange={(e) => dispatch({ type: "issue", index, patch: { lines: e.target.value } })}
        />
      </div>
      <Button
        variant="secondary"
        disabled={disabled}
        onClick={() => dispatch({ type: "remove-issue", index })}
      >
        {t("internal.label.remove-issue")}
      </Button>
    </li>
  );
});

export function LabelForm({
  testBillId,
  pages,
  state,
  dispatch,
  shownPage,
  onShowPage,
  disabled = false,
  onRowDraw,
}: {
  readonly testBillId: string;
  readonly pages: readonly number[];
  readonly state: LabelFormState;
  readonly dispatch: Dispatch<LabelAction>;
  /** The index in `pages` of the page whose lines are shown. */
  readonly shownPage: number;
  readonly onShowPage: (index: number) => void;
  readonly disabled?: boolean;
  readonly onRowDraw?: () => void;
}) {
  const billId = useId();
  const page = pages[shownPage];
  const lines = page !== undefined ? (state.pages[page] ?? []) : [];
  return (
    <div className="flex flex-col gap-6" data-testid="label-form">
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("internal.label.page-lines")}</h2>
        <div
          className="flex flex-wrap gap-2"
          role="tablist"
          aria-label={t("internal.label.page-tabs")}
        >
          {pages.map((p, i) => (
            <Button
              key={p}
              role="tab"
              aria-selected={i === shownPage}
              variant={i === shownPage ? "primary" : "secondary"}
              onClick={() => onShowPage(i)}
            >
              {tf("internal.picture.alt", { page: p, total: pages.length })}
            </Button>
          ))}
        </div>
        {page !== undefined ? (
          <div role="tabpanel" className="flex flex-col gap-2">
            <ol className="flex flex-col gap-2">
              {lines.map((line, i) => (
                <LineRow
                  key={line.key}
                  page={page}
                  index={i}
                  line={line}
                  dispatch={dispatch}
                  disabled={disabled}
                  onDraw={onRowDraw}
                />
              ))}
            </ol>
            <div>
              <Button
                variant="secondary"
                disabled={disabled}
                onClick={() => dispatch({ type: "add-line", page })}
              >
                {t("internal.label.add-line")}
              </Button>
            </div>
          </div>
        ) : (
          <p>{t("internal.label.no-pages")}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("internal.label.issues")}</h2>
        <p className="text-sm text-muted-foreground">{t("internal.label.issues-hint")}</p>
        <ul className="flex flex-col gap-2">
          {state.issues.map((issue, i) => (
            <IssueRow
              key={issue.key}
              index={i}
              issue={issue}
              dispatch={dispatch}
              disabled={disabled}
            />
          ))}
        </ul>
        <div>
          <Button
            variant="secondary"
            disabled={disabled}
            onClick={() => dispatch({ type: "add-issue" })}
          >
            {t("internal.label.add-issue")}
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">
          <label htmlFor={billId}>{t("internal.label.bill")}</label>
        </h2>
        <p id={`${billId}-hint`} className="text-sm text-muted-foreground">
          {t("internal.label.bill-hint")}
        </p>
        <Textarea
          id={billId}
          aria-describedby={`${billId}-hint`}
          className="min-h-64 font-mono text-sm"
          spellCheck={false}
          value={state.labelledBill}
          disabled={disabled}
          onChange={(e) => dispatch({ type: "bill", text: e.target.value })}
        />
        <div>
          <Button
            variant="secondary"
            disabled={disabled || state.labelledBill.trim() !== ""}
            onClick={() => dispatch({ type: "bill", text: labelledBillTemplate(testBillId) })}
          >
            {t("internal.label.bill-template")}
          </Button>
        </div>
      </section>
    </div>
  );
}
