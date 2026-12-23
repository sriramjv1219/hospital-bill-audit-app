"use client";

import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ApiClient } from "@/units/internal-ui/api/ApiClient";
import { checkRows, problemsToCells, type ProblemLine } from "@/units/internal-ui/csv/checkRows";
import { downloadText } from "@/units/internal-ui/csv/download";
import { ProblemsList } from "@/units/internal-ui/csv/ProblemsList";
import { checkFileSize, readCsv, toCsv } from "@/units/internal-ui/csv/readCsv";
import { templateFor } from "@/units/internal-ui/csv/template";
import { bodyBytes, MAX_CHANGE_SET_BYTES, type Edit } from "@/units/internal-ui/library/edits";
import { ItemField } from "@/units/internal-ui/library/ItemField";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t, tf } from "@/text/catalogue";

/*
 * The CSV import of one reference list (internal-ui W6 steps 3 to 6; frontend-components CsvImport;
 * security-design section 7; S5, S6, S18; code-generation Step 22). The file is checked in the
 * browser first: its size from `File.size`, then the reader's row limit, the header, the cells and
 * duplicates. Nothing is sent until every row is ready; the API's problems are then listed by line
 * and column. The file is read into memory only and never stored.
 */

const WHY_MAX = 1000;
const SOURCE_MAX = 500;

type Checked =
  | { readonly kind: "none" }
  | { readonly kind: "checking"; readonly done: number; readonly total: number }
  | { readonly kind: "ready"; readonly edits: readonly Edit[] }
  | { readonly kind: "problems"; readonly lines: readonly ProblemLine[]; readonly more: boolean }
  | { readonly kind: "refused"; readonly text: string };

export function CsvImport({
  list,
  client,
  pagePath,
  onProposed,
}: {
  readonly list: string;
  readonly client: ApiClient;
  readonly pagePath: string;
  readonly onProposed?: () => void;
}) {
  const base = useId();
  const [checked, setChecked] = useState<Checked>({ kind: "none" });
  const [why, setWhy] = useState("");
  const [source, setSource] = useState("");
  const [tried, setTried] = useState(false);
  const [changeId, setChangeId] = useState<string | undefined>();
  const [ended, setEnded] = useState(false);
  const running = useRef<AbortController | undefined>(undefined);

  if (ended) return <SessionEnded pagePath={pagePath} />;

  const pick = async (file: File | undefined) => {
    running.current?.abort();
    setChangeId(undefined);
    if (!file) {
      setChecked({ kind: "none" });
      return;
    }
    const tooBig = checkFileSize(file.size);
    if (tooBig) {
      setChecked({ kind: "refused", text: t("internal.csv.too-big") });
      return;
    }
    const controller = new AbortController();
    running.current = controller;
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (!controller.signal.aborted)
        setChecked({ kind: "refused", text: t("internal.csv.unreadable") });
      return;
    }
    if (controller.signal.aborted) return;
    const read = readCsv(text);
    if (!read.ok) {
      const r = read.refusal;
      setChecked({
        kind: "refused",
        text:
          r.kind === "too-many"
            ? t("internal.csv.too-many")
            : r.kind === "bad-quote"
              ? tf("internal.csv.bad-quote", { line: r.line })
              : r.kind === "empty"
                ? t("internal.csv.empty")
                : t("internal.csv.too-big"),
      });
      return;
    }
    setChecked({ kind: "checking", done: 0, total: read.rows.length - 1 });
    const answer = await checkRows(list, read.rows, {
      why,
      source,
      signal: controller.signal,
      onProgress: (done, total) => setChecked({ kind: "checking", done, total }),
    });
    if (answer.kind === "aborted") return;
    setChecked(answer);
  };

  const whyMissing = why.trim() === "";
  const sourceMissing = source.trim() === "";
  return (
    <section
      className="flex flex-col gap-4 rounded-lg border border-border-input/40 p-4"
      data-testid="csv-import"
    >
      <h2 className="text-lg font-semibold">{t("internal.csv.heading")}</h2>
      <div>
        <Button
          variant="secondary"
          onClick={() =>
            downloadText(
              toCsv([templateFor(list)]),
              `${list}-template.csv`,
              "text/csv;charset=utf-8",
            )
          }
        >
          {t("internal.csv.template")}
        </Button>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${base}-file`} className="font-medium">
          {t("internal.csv.file")}
        </label>
        <input
          id={`${base}-file`}
          type="file"
          accept=".csv,text/csv"
          className="min-h-11"
          data-testid="csv-file"
          onChange={(event) => void pick(event.target.files?.[0])}
        />
      </div>
      {checked.kind === "checking" ? (
        <p role="status" data-testid="csv-checking">
          {tf("internal.csv.checking", { done: checked.done, total: checked.total })}
        </p>
      ) : null}
      {checked.kind === "refused" ? (
        <p role="alert" data-testid="csv-refused">
          {checked.text}
        </p>
      ) : null}
      {checked.kind === "problems" ? (
        <ProblemsList lines={checked.lines} more={checked.more} />
      ) : null}
      {checked.kind === "ready" ? (
        <>
          <p role="status" data-testid="csv-ready">
            {tf("internal.csv.ready", { rows: checked.edits.length })}
          </p>
          <ItemField
            id={`${base}-why`}
            spec={{ name: "why", kind: "list", optional: false }}
            label={t("internal.field.why")}
            hint=""
            value={why}
            onChange={(next) => setWhy(next.slice(0, WHY_MAX))}
            {...(tried && whyMissing
              ? { error: tf("internal.form.required", { field: t("internal.field.why") }) }
              : {})}
          />
          <ItemField
            id={`${base}-source`}
            spec={{ name: "changeSource", kind: "text", optional: false }}
            label={t("internal.field.change-source")}
            value={source}
            onChange={(next) => setSource(next.slice(0, SOURCE_MAX))}
            {...(tried && sourceMissing
              ? {
                  error: tf("internal.form.required", { field: t("internal.field.change-source") }),
                }
              : {})}
          />
          <ActionPanel
            testId="csv-send"
            label={t("internal.csv.send")}
            beforeSend={() => {
              setTried(true);
              if (whyMissing || sourceMissing) return false;
              const body = { edits: checked.edits, why: why.trim(), source: source.trim() };
              if (bodyBytes(body) > MAX_CHANGE_SET_BYTES) {
                setChecked({ kind: "refused", text: t("internal.csv.body-too-big") });
                return false;
              }
              return true;
            }}
            run={() =>
              client.call("POST /rules/reference-items", {
                body: { edits: checked.edits, why: why.trim(), source: source.trim() },
              })
            }
            onRefused={(error) => {
              if (error.problems && error.problems.length > 0) {
                setChecked({ kind: "problems", ...problemsToCells(list, error.problems) });
              }
            }}
            onDone={(answer) => {
              const data = (answer.data ?? {}) as { changeId?: unknown };
              setChangeId(typeof data.changeId === "string" ? data.changeId : undefined);
              onProposed?.();
            }}
            doneText={t("internal.form.proposed")}
            onStepUp={() => undefined}
            onSessionEnded={() => setEnded(true)}
          />
        </>
      ) : null}
      {changeId && /^chg_[A-Za-z0-9_-]{22}$/.test(changeId) ? (
        <p>
          <InternalLink href={`/internal/rules/changes/${changeId}`} prefetch>
            {t("internal.form.open-change")}
          </InternalLink>
        </p>
      ) : null}
    </section>
  );
}
