"use client";
// One bill line on M6a (W15 steps 1, 3 and 5; BR6.6, BR6.9): "As read", "Means", the values in a
// table that scrolls in its own area at 320 px, "Changed by you", the held fields with "This is
// right", "Fix this line" (the editor in place) and "Undo" while this tab holds the replaced value.
// The card is memoised on its own line object and its flags, so a keystroke in the search redraws
// only the cards whose visibility changes; a card that does not match is hidden, not removed.
import { memo, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { LineView } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { Money } from "@/units/family-ui/parts/Money";
import { heldNames } from "@/units/family-ui/screens/confirm/ConfirmParts";
import { lineAnswers } from "@/units/family-ui/screens/confirm/lineAnswers";
import { LineEditor, type LineEditorProps } from "./LineEditor";
import { shownPaise } from "./money";

/** A value cell: money as ₹ with lakh grouping, anything else as given. */
function Value({ value, money }: { readonly value?: string; readonly money: boolean }) {
  if (value === undefined) return null;
  const paise = money ? shownPaise(value) : undefined;
  return paise === undefined ? <>{value}</> : <Money paise={paise} />;
}

/** The props of a line card. */
export interface LineCardProps {
  readonly line: LineView;
  readonly number: number;
  readonly visible: boolean;
  readonly editing: boolean;
  readonly canUndo: boolean;
  readonly busy: boolean;
  readonly error?: string;
  readonly onFix: (lineId: string) => void;
  readonly onCancel: (lineId: string) => void;
  readonly onRight: (line: LineView) => void;
  readonly onUndo: (line: LineView) => void;
  readonly onSave: LineEditorProps["onSave"];
}

/** One line card. */
export const LineCard = memo(function LineCard(props: LineCardProps) {
  const { line, number, visible, editing, canUndo, busy, error } = props;
  const wasEditing = useRef(editing);
  const fixId = `lines-fix-${line.lineId}`;
  const held = line.toConfirm === true && (line.heldBy?.length ?? 0) > 0;
  const canConfirm = held && "answers" in lineAnswers(line, {});

  // "Cancel" or a save closes the editor: focus goes back to "Fix this line".
  useEffect(() => {
    if (wasEditing.current && !editing) document.getElementById(fixId)?.focus();
    wasEditing.current = editing;
  }, [editing, fixId]);

  return (
    <li hidden={!visible} className="card" data-testid="lines-card" data-line-id={line.lineId}>
      <p className="text-sm text-muted-foreground">{tf("family.lines.line", { number })}</p>
      <p className="mt-1 text-sm font-semibold">{t("family.lines.as-read")}</p>
      <p className="break-words" data-testid="lines-as-read">
        {line.originalDescription}
      </p>
      {line.standardDescription ? (
        <>
          <p className="mt-1 text-sm font-semibold">{t("family.lines.means")}</p>
          <p className="break-words">{line.standardDescription}</p>
        </>
      ) : null}
      <div className="mt-2 overflow-x-auto" data-testid="lines-values">
        <table className="min-w-max text-left text-sm">
          <thead>
            <tr>
              <th scope="col" className="pr-4">
                {t("family.lines.quantity")}
              </th>
              <th scope="col" className="pr-4">
                {t("family.lines.rate")}
              </th>
              <th scope="col">{t("family.lines.amount")}</th>
            </tr>
          </thead>
          <tbody>
            <tr className="tabular-nums">
              <td className="pr-4">
                <Value value={line.quantity?.value} money={false} />
              </td>
              <td className="pr-4">
                <Value value={line.unitRate?.value} money />
              </td>
              <td data-testid="lines-amount">
                <Value value={line.netAmount.value} money />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {line.correctedByUser ? (
        <p className="mt-2 font-semibold" data-testid="lines-changed">
          {t("family.lines.changed")}
        </p>
      ) : null}
      {held ? (
        <p className="mt-2" data-testid="lines-held">
          {tf("family.confirm.held-by", { fields: heldNames(line) })}
        </p>
      ) : null}
      {error ? (
        <p className="mt-2 font-medium text-destructive" data-testid="lines-card-error">
          {error}
        </p>
      ) : null}
      {editing ? (
        <LineEditor
          line={line}
          number={number}
          onSave={props.onSave}
          onCancel={() => props.onCancel(line.lineId)}
        />
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {canConfirm ? (
            <Button
              variant="secondary"
              onClick={() => (busy ? undefined : props.onRight(line))}
              aria-disabled={busy ? true : undefined}
              data-testid="lines-right"
            >
              {t("family.confirm.this-is-right")}
            </Button>
          ) : null}
          <Button
            id={fixId}
            variant="secondary"
            onClick={() => props.onFix(line.lineId)}
            data-testid="lines-fix"
          >
            {t("family.lines.fix")}
          </Button>
          {canUndo ? (
            <Button
              variant="secondary"
              onClick={() => (busy ? undefined : props.onUndo(line))}
              aria-disabled={busy ? true : undefined}
              data-testid="lines-undo"
            >
              {t("family.lines.undo")}
            </Button>
          ) : null}
        </div>
      )}
    </li>
  );
});
