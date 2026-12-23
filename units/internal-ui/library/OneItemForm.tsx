"use client";

import { useId, useMemo, useState } from "react";
import { PROVENANCE_FIELDS } from "@/contracts/shared/library/values";
import type { ApiClient } from "@/units/internal-ui/api/ApiClient";
import type { OperationKey } from "@/units/internal-ui/api/operationKeys";
import {
  buildEdit,
  type EditShape,
  type FieldProblem,
  type Operation,
} from "@/units/internal-ui/library/edits";
import { fieldText, isoToDayMonthYear, type FieldSpec } from "@/units/internal-ui/library/fields";
import { ItemField } from "@/units/internal-ui/library/ItemField";
import { fieldProblemText, problemInput, problemsOf } from "@/units/internal-ui/library/problems";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t, tf } from "@/text/catalogue";

/*
 * The one-item edit form (internal-ui W6 steps 1, 2 and 6; frontend-components OneItemForm;
 * security-design section 7; code-generation Steps 21 and 23): the operation, the item's value
 * fields from its CN-IU6 schema, the unit where the list needs one, the four provenance fields and
 * the change's why and source. `end` shows only the end date. Every required field is named before
 * sending; the API's problems are shown next to the inputs they name. Proposing needs no step-up.
 */

/** The item being changed, as the list read it. */
export interface ItemStart {
  readonly itemKey: string;
  readonly revision: number;
  readonly value: Readonly<Record<string, unknown>>;
  readonly unit?: string;
  readonly source?: string;
  readonly effectiveFrom?: string;
  readonly owner?: string;
  readonly reviewDate?: string;
}

/** The change set's own limits (rules-access ProposeChangeBody). */
const WHY_MAX = 1000;
const SOURCE_MAX = 500;

export function OneItemForm({
  shape,
  operations,
  start,
  defaultOwner,
  proposeKey,
  pagePath,
  client,
  fieldsFor,
  onProposed,
  onClose,
}: {
  readonly shape: EditShape;
  readonly operations: readonly Operation[];
  readonly start?: ItemStart;
  readonly defaultOwner: string;
  readonly proposeKey: OperationKey;
  readonly pagePath: string;
  readonly client: ApiClient;
  /** The value fields for a typed key (the analysis-setting list types `value` by its key). */
  readonly fieldsFor?: (itemKey: string) => readonly FieldSpec[];
  readonly onProposed?: () => void;
  readonly onClose?: () => void;
}) {
  const base = useId();
  const [operation, setOperation] = useState<Operation>(operations[0] ?? "add");
  const [itemKey, setItemKey] = useState(start?.itemKey ?? "");
  const fields = useMemo(
    () => (fieldsFor ? fieldsFor(itemKey.trim()) : shape.fields),
    [fieldsFor, itemKey, shape.fields],
  );
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.name, fieldText(f, start?.value?.[f.name])])),
  );
  const [unit, setUnit] = useState(start?.unit ?? "");
  const [provenance, setProvenance] = useState<Record<string, string>>({
    source: start?.source ?? "",
    effectiveFrom: start?.effectiveFrom ? isoToDayMonthYear(start.effectiveFrom) : "",
    owner: start?.owner ?? defaultOwner,
    reviewDate: start?.reviewDate ? isoToDayMonthYear(start.reviewDate) : "",
  });
  const [endOn, setEndOn] = useState("");
  const [why, setWhy] = useState("");
  const [source, setSource] = useState("");
  const [tried, setTried] = useState(false);
  const [apiErrors, setApiErrors] = useState<Record<string, string>>({});
  const [proposed, setProposed] = useState<{ changeId: string; warnings: number } | undefined>();
  const [ended, setEnded] = useState(false);

  const built = buildEdit(
    { ...shape, fields },
    {
      operation,
      itemKey: shape.targetType === "labelling-settings" ? "settings" : itemKey,
      ...(start ? { beforeRevision: start.revision } : {}),
      endOn,
      values,
      unit,
      provenance,
    },
  );
  const localProblems: FieldProblem[] = built.ok ? [] : built.problems;
  const changeProblems: FieldProblem[] = [
    ...(why.trim() === "" ? [{ field: "why", reason: "required" as const }] : []),
    ...(source.trim() === "" ? [{ field: "changeSource", reason: "required" as const }] : []),
  ];
  const errorOf = (name: string): string | undefined => {
    if (tried) {
      const local = [...localProblems, ...changeProblems].find((p) => p.field === name);
      if (local) {
        if (name === "why") return tf("internal.form.required", { field: t("internal.field.why") });
        if (name === "changeSource") {
          return tf("internal.form.required", { field: t("internal.field.change-source") });
        }
        return fieldProblemText(name, local.reason);
      }
    }
    return apiErrors[name];
  };
  if (ended) return <SessionEnded pagePath={pagePath} />;

  const id = (name: string) => `${base}-${name}`;
  const isAdd = operation === "add";
  const heading = start
    ? tf("internal.form.heading-edit", { item: start.itemKey })
    : t("internal.form.heading-add");
  return (
    <section
      className="flex flex-col gap-4 rounded-lg border border-border-input/40 p-4"
      data-testid="one-item-form"
    >
      <h2 className="text-lg font-semibold">{heading}</h2>
      {operations.length > 1 ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="font-medium">{t("internal.field.operation")}</legend>
          <div className="flex flex-wrap gap-4">
            {operations.map((op) => (
              <label key={op} className="flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name={id("operation")}
                  value={op}
                  checked={operation === op}
                  onChange={() => setOperation(op)}
                  className="size-5"
                />
                {t(`internal.op.${op}`)}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      {shape.targetType !== "labelling-settings" && isAdd && !start ? (
        <ItemField
          id={id("itemKey")}
          spec={{ name: "itemKey", kind: "text", optional: false }}
          value={itemKey}
          onChange={setItemKey}
          hint={t("internal.form.key-hint")}
          {...(errorOf("itemKey") ? { error: errorOf("itemKey")! } : {})}
        />
      ) : null}
      {operation === "end" ? (
        <ItemField
          id={id("endOn")}
          spec={{ name: "endOn", kind: "text", optional: false }}
          value={endOn}
          onChange={setEndOn}
          hint={t("internal.form.date-hint")}
          {...(errorOf("endOn") ? { error: errorOf("endOn")! } : {})}
        />
      ) : (
        <>
          {fields.map((spec) => (
            <ItemField
              key={spec.name}
              id={id(`v-${spec.name}`)}
              spec={spec}
              value={values[spec.name] ?? ""}
              onChange={(next) => setValues((v) => ({ ...v, [spec.name]: next }))}
              {...(errorOf(spec.name) ? { error: errorOf(spec.name)! } : {})}
            />
          ))}
          {shape.withUnit ? (
            <ItemField
              id={id("unit")}
              spec={{ name: "unit", kind: "text", optional: false }}
              value={unit}
              onChange={setUnit}
              {...(errorOf("unit") ? { error: errorOf("unit")! } : {})}
            />
          ) : null}
          {PROVENANCE_FIELDS.map((name) => (
            <ItemField
              key={name}
              id={id(name)}
              spec={{ name, kind: "text", optional: false }}
              value={provenance[name] ?? ""}
              onChange={(next) => setProvenance((p) => ({ ...p, [name]: next }))}
              {...(name === "effectiveFrom" || name === "reviewDate"
                ? { hint: t("internal.form.date-hint") }
                : {})}
              {...(errorOf(name) ? { error: errorOf(name)! } : {})}
            />
          ))}
        </>
      )}
      <ItemField
        id={id("why")}
        spec={{ name: "why", kind: "list", optional: false }}
        label={t("internal.field.why")}
        hint=""
        value={why}
        onChange={(next) => setWhy(next.slice(0, WHY_MAX))}
        {...(errorOf("why") ? { error: errorOf("why")! } : {})}
      />
      <ItemField
        id={id("changeSource")}
        spec={{ name: "changeSource", kind: "text", optional: false }}
        label={t("internal.field.change-source")}
        value={source}
        onChange={(next) => setSource(next.slice(0, SOURCE_MAX))}
        {...(errorOf("changeSource") ? { error: errorOf("changeSource")! } : {})}
      />
      <ActionPanel
        testId="propose-panel"
        label={t("internal.form.propose")}
        beforeSend={() => {
          setTried(true);
          setApiErrors({});
          return built.ok && changeProblems.length === 0;
        }}
        run={() =>
          client.call(proposeKey, {
            body: {
              edits: [built.ok ? built.edit : undefined],
              why: why.trim(),
              source: source.trim(),
            },
          })
        }
        onRefused={(error) => {
          const mapped: Record<string, string> = {};
          for (const p of problemsOf(error.problems)) {
            const input = problemInput(p.field, {
              flat: shape.flat,
              ...(shape.list ? { list: shape.list } : {}),
            });
            if (input && !mapped[input]) {
              mapped[input] = apiProblemText(input, p.reason);
            }
          }
          setApiErrors(mapped);
        }}
        onDone={(answer) => {
          const data = (answer.data ?? {}) as { changeId?: string; warnings?: unknown[] };
          setProposed({
            changeId: typeof data.changeId === "string" ? data.changeId : "",
            warnings: Array.isArray(data.warnings) ? data.warnings.length : 0,
          });
          onProposed?.();
        }}
        doneText={t("internal.form.proposed")}
        onStepUp={() => undefined}
        onSessionEnded={() => setEnded(true)}
      />
      {proposed ? (
        <div className="flex flex-col gap-1" data-testid="proposed">
          {proposed.warnings > 0 ? (
            <p>{tf("internal.form.keep-live", { count: proposed.warnings })}</p>
          ) : null}
          {/^chg_[A-Za-z0-9_-]{22}$/.test(proposed.changeId) ? (
            <p>
              <InternalLink href={`/internal/rules/changes/${proposed.changeId}`} prefetch>
                {t("internal.form.open-change")}
              </InternalLink>
            </p>
          ) : null}
        </div>
      ) : null}
      {onClose ? (
        <div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 font-semibold text-primary underline underline-offset-4"
          >
            {t("internal.form.cancel")}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** An API problem's line for an input: "<Field> is required." or "<Field> is not accepted." */
function apiProblemText(input: string, reason: string | undefined): string {
  return fieldProblemText(
    input,
    reason === "missing" || reason === "required" ? "required" : "value",
  );
}
