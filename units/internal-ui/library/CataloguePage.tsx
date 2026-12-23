"use client";

import { useCallback, useState } from "react";
import { CatalogueValue } from "@/contracts/shared/library/values";
import { Button } from "@/components/ui/button";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import type { EditShape } from "@/units/internal-ui/library/edits";
import { CATALOGUE_FIELDS } from "@/units/internal-ui/library/fields";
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
import { t } from "@/text/catalogue";

/*
 * `/internal/rules/catalogue` (internal-ui W6; CN-IU5; code-generation Step 23), domain admins only:
 * the standard catalogue entries, 200 a page, each with Edit, and "Add an item". The form is built
 * from the CN-IU6 catalogue schema and sends a flat `after`. No CSV import.
 */
export const CATALOGUE_PATH = "/internal/rules/catalogue";

export const CATALOGUE_SHAPE: EditShape = Object.freeze({
  targetType: "catalogue-entry",
  fields: CATALOGUE_FIELDS,
  withUnit: false,
  flat: true,
  valueSchema: CatalogueValue,
});

type Editing =
  | { readonly kind: "none" }
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly row: ItemRow };

export function CataloguePage({
  staffId,
  client = tabClient(),
}: {
  readonly staffId: string;
  readonly client?: ApiClient;
}) {
  const [editing, setEditing] = useState<Editing>({ kind: "none" });
  const rowsOf = useCallback((answer: unknown) => itemRowsOf(answer, false), []);
  const paged = usePagedRows<ItemRow>("GET /rules/catalogue-entries", {}, rowsOf, nextOf, client);
  return (
    <section className="flex flex-col gap-4" data-testid="catalogue">
      <h1 className="text-2xl font-semibold">{t("internal.catalogue.heading")}</h1>
      <div>
        <Button variant="secondary" onClick={() => setEditing({ kind: "add" })}>
          {t("internal.items.new")}
        </Button>
      </div>
      {editing.kind !== "none" ? (
        <OneItemForm
          key={editing.kind === "edit" ? editing.row.itemKey : "add"}
          shape={CATALOGUE_SHAPE}
          operations={editing.kind === "edit" ? ["replace", "end"] : ["add"]}
          {...(editing.kind === "edit" ? { start: itemStart(editing.row) } : {})}
          defaultOwner={staffId}
          proposeKey="POST /rules/catalogue-entries"
          pagePath={CATALOGUE_PATH}
          client={client}
          onClose={() => setEditing({ kind: "none" })}
        />
      ) : null}
      <LoadState data={paged.first} pagePath={CATALOGUE_PATH}>
        {() => (
          <>
            <DataTable<ItemRow>
              caption={t("internal.catalogue.caption")}
              rows={paged.rows}
              rowKey={(r) => r.itemKey}
              {...(paged.hasMore ? { onMore: paged.more } : {})}
              loadingMore={paged.loadingMore}
              columns={[
                { header: t("internal.field.item"), cell: (r) => r.key },
                {
                  header: t("internal.items.value"),
                  cell: (r) => valueSummary(CATALOGUE_FIELDS, r.value),
                },
                { header: t("internal.field.version"), cell: (r) => String(r.revision) },
                { header: t("internal.field.owner"), cell: (r) => r.owner },
                {
                  header: t("internal.field.review-date"),
                  cell: (r) => <DateTime value={r.reviewDate} dateOnly />,
                },
                {
                  header: t("internal.items.edit"),
                  cell: (r) => (
                    <Button
                      variant="secondary"
                      aria-label={`${t("internal.items.edit")} ${r.key}`}
                      onClick={() => setEditing({ kind: "edit", row: r })}
                    >
                      {t("internal.items.edit")}
                    </Button>
                  ),
                },
              ]}
            />
            {paged.moreError ? <ErrorSummary error={paged.moreError} /> : null}
          </>
        )}
      </LoadState>
    </section>
  );
}
