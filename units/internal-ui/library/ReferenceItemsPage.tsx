"use client";

import { useCallback, useId, useMemo, useState } from "react";
import { REFERENCE_LISTS } from "@/contracts/shared/library/vocabulary";
import { REFERENCE_VALUES } from "@/contracts/shared/library/values";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import { CsvImport } from "@/units/internal-ui/csv/CsvImport";
import type { EditShape } from "@/units/internal-ui/library/edits";
import { needsUnit, referenceFields } from "@/units/internal-ui/library/fields";
import {
  itemRowsOf,
  itemStart,
  nextOf,
  valueSummary,
  type ItemRow,
} from "@/units/internal-ui/library/items";
import { OneItemForm } from "@/units/internal-ui/library/OneItemForm";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/rules/reference-items` (internal-ui W6; frontend-components ReferenceItemsPage; BR3.5;
 * code-generation Step 21). One reference list at a time, 200 items a page; for a domain admin, an
 * Edit button per item, "Add an item" and the list's CSV import. Every change is proposed with
 * `POST rules/reference-items` and takes effect only after approval. Ops reads the list only.
 */
export const REFERENCE_ITEMS_PATH = "/internal/rules/reference-items";

/** How a list's edits are built. */
export function referenceShape(list: string): EditShape {
  const valueSchema = (REFERENCE_VALUES as Record<string, z.ZodType | undefined>)[list];
  return {
    targetType: "reference-item",
    list,
    fields: referenceFields(list),
    withUnit: needsUnit(list),
    flat: false,
    ...(valueSchema ? { valueSchema } : {}),
  };
}

type Editing =
  | { readonly kind: "none" }
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly row: ItemRow };

export function ReferenceItemsPage({
  roles,
  staffId,
  client = tabClient(),
  initialList = REFERENCE_LISTS[0],
}: {
  readonly roles: readonly StaffRole[];
  readonly staffId: string;
  readonly client?: ApiClient;
  readonly initialList?: string;
}) {
  const selectId = useId();
  const [list, setList] = useState<string>(initialList);
  const [editing, setEditing] = useState<Editing>({ kind: "none" });
  const canEdit = roles.includes("domain-admin");
  const shape = useMemo(() => referenceShape(list), [list]);
  const rowsOf = useCallback((answer: unknown) => itemRowsOf(answer, true), []);
  const paged = usePagedRows<ItemRow>(
    "GET /rules/reference-items",
    { list },
    rowsOf,
    nextOf,
    client,
  );
  const fieldsFor = useMemo(
    () => (list === "analysis-setting" ? (key: string) => referenceFields(list, key) : undefined),
    [list],
  );

  return (
    <section className="flex flex-col gap-4" data-testid="reference-items">
      <h1 className="text-2xl font-semibold">{t("internal.items.heading")}</h1>
      <div className="flex flex-col gap-1">
        <label htmlFor={selectId} className="font-medium">
          {t("internal.items.choose-list")}
        </label>
        <select
          id={selectId}
          value={list}
          onChange={(e) => {
            setList(e.target.value);
            setEditing({ kind: "none" });
          }}
          className="min-h-11 w-full max-w-sm rounded-lg border border-border-input bg-background px-3"
        >
          {REFERENCE_LISTS.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {canEdit ? (
        <div>
          <Button variant="secondary" onClick={() => setEditing({ kind: "add" })}>
            {t("internal.items.new")}
          </Button>
        </div>
      ) : (
        <p data-testid="items-admin-only">{t("internal.items.admin-only")}</p>
      )}
      {canEdit && editing.kind !== "none" ? (
        <OneItemForm
          key={editing.kind === "edit" ? `${list}:${editing.row.itemKey}` : `${list}:add`}
          shape={shape}
          operations={editing.kind === "edit" ? ["replace", "end"] : ["add"]}
          {...(editing.kind === "edit" ? { start: itemStart(editing.row) } : {})}
          defaultOwner={staffId}
          proposeKey="POST /rules/reference-items"
          pagePath={REFERENCE_ITEMS_PATH}
          client={client}
          {...(fieldsFor ? { fieldsFor } : {})}
          onClose={() => setEditing({ kind: "none" })}
        />
      ) : null}
      <LoadState data={paged.first} pagePath={REFERENCE_ITEMS_PATH}>
        {() => (
          <>
            <DataTable<ItemRow>
              caption={tf("internal.items.caption", { list })}
              rows={paged.rows}
              rowKey={(r) => r.itemKey}
              {...(paged.hasMore ? { onMore: paged.more } : {})}
              loadingMore={paged.loadingMore}
              columns={[
                { header: t("internal.field.item"), cell: (r) => r.key },
                {
                  header: t("internal.items.value"),
                  cell: (r) =>
                    valueSummary(
                      list === "analysis-setting" ? referenceFields(list, r.key) : shape.fields,
                      r.value,
                    ),
                },
                ...(shape.withUnit
                  ? [{ header: t("internal.field.unit"), cell: (r: ItemRow) => r.unit ?? "" }]
                  : []),
                { header: t("internal.field.version"), cell: (r) => String(r.revision) },
                { header: t("internal.field.owner"), cell: (r) => r.owner },
                {
                  header: t("internal.field.review-date"),
                  cell: (r) => <DateTime value={r.reviewDate} dateOnly />,
                },
                {
                  header: t("internal.field.effective-from"),
                  cell: (r) => <DateTime value={r.effectiveFrom} dateOnly />,
                },
                ...(canEdit
                  ? [
                      {
                        header: t("internal.items.edit"),
                        cell: (r: ItemRow) => (
                          <Button
                            variant="secondary"
                            aria-label={`${t("internal.items.edit")} ${r.key}`}
                            onClick={() => setEditing({ kind: "edit", row: r })}
                          >
                            {t("internal.items.edit")}
                          </Button>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
            {paged.moreError ? <ErrorSummary error={paged.moreError} /> : null}
          </>
        )}
      </LoadState>
      {canEdit ? (
        <CsvImport key={list} list={list} client={client} pagePath={REFERENCE_ITEMS_PATH} />
      ) : null}
    </section>
  );
}
