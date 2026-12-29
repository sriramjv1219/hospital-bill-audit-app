"use client";
// The line editor, in place on its card (W15 step 3; BR6.3, BR6.9; FD R-16; S12, S15): the line
// text, date, quantity, rate and amount, plus gross amount, discount, tax and MRP when the line
// has them. Numbers only, any Indian or Western grouping; an empty or non-number field shows its
// message under it, focus moves to the first such field and the message is announced
// assertively; nothing is sent. The values stay in the editor's own state, so typing does not
// redraw the list, and a failed save keeps them. "Cancel" closes it and the card puts focus back
// on "Fix this line".
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { LineView } from "@/contracts/types/shapes";
import { t, tf, type TextKey } from "@/text/catalogue";
import { TextRow } from "@/units/family-ui/screens/confirm/ConfirmParts";
import { editFields, lineEdits, startValue, type EditField, type LineEdit } from "./lineEdits";

/** The label of each field. */
export const FIELD_LABEL: Readonly<Record<EditField, TextKey>> = {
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

/** What a save answered: done, a field the server refused (422), or a failure. */
export type SaveAnswer =
  | { readonly kind: "saved" }
  | { readonly kind: "field"; readonly field: EditField; readonly problem: TextKey }
  | { readonly kind: "failed" };

/** Sends a line's changes and says how it went. */
export interface LineSaver {
  (line: LineView, edits: LineEdit[]): Promise<SaveAnswer>;
}

/** The props of the editor. */
export interface LineEditorProps {
  readonly line: LineView;
  readonly number: number;
  readonly onSave: LineSaver;
  readonly onCancel: () => void;
}

/** The editor of one line. */
export function LineEditor({ line, number, onSave, onCancel }: LineEditorProps) {
  const fields = editFields(line);
  const [typed, setTyped] = useState<Partial<Record<EditField, string>>>({});
  const [problems, setProblems] = useState<Partial<Record<EditField, TextKey>>>({});
  const [failed, setFailed] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [busy, setBusy] = useState(false);
  const idOf = (field: EditField) => `lines-${line.lineId}-${field}`;

  function showProblems(found: Partial<Record<EditField, TextKey>>) {
    setProblems(found);
    const first = fields.find((f) => found[f]);
    if (!first) return;
    document.getElementById(idOf(first))?.focus();
    setAnnounce(t(found[first]!));
  }

  async function save() {
    if (busy) return;
    setFailed(false);
    setAnnounce("");
    const result = lineEdits(line, typed);
    if ("problems" in result) return showProblems(result.problems);
    setProblems({});
    if (result.edits.length === 0) return onCancel();
    setBusy(true);
    const answer = await onSave(line, result.edits);
    setBusy(false);
    if (answer.kind === "field") showProblems({ [answer.field]: answer.problem });
    else if (answer.kind === "failed") {
      setFailed(true);
      setAnnounce(t("family.lines.save-failed"));
    }
  }

  return (
    <form
      className="mt-3 border-t border-border-input/30 pt-3"
      aria-labelledby={`${idOf("description")}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      noValidate
      data-testid="lines-editor"
    >
      <h3 id={`${idOf("description")}-heading`} className="font-semibold">
        {tf("family.lines.fix-heading", { number })}
      </h3>
      {fields.map((field) => (
        <TextRow
          key={field}
          id={idOf(field)}
          label={t(FIELD_LABEL[field])}
          hint={field === "serviceDate" ? t("family.confirm.date-hint") : undefined}
          value={typed[field] ?? startValue(line, field)}
          onChange={(value) => {
            setTyped((now) => ({ ...now, [field]: value }));
            setProblems((now) => ({ ...now, [field]: undefined }));
          }}
          error={problems[field] ? t(problems[field]) : undefined}
          inputMode={field === "description" || field === "serviceDate" ? "text" : "decimal"}
          testId={`lines-input-${field}`}
        />
      ))}
      <div role="alert" className="sr-only" data-testid="lines-editor-announce">
        {announce}
      </div>
      {failed ? (
        <p className="mt-2 font-medium text-destructive" data-testid="lines-save-failed">
          {t("family.lines.save-failed")}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" aria-disabled={busy ? true : undefined} data-testid="lines-save">
          {t("family.lines.save")}
        </Button>
        <Button variant="secondary" onClick={onCancel} data-testid="lines-cancel">
          {t("family.common.cancel")}
        </Button>
      </div>
    </form>
  );
}
