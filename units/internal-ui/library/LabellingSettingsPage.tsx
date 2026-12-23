"use client";

import { useState } from "react";
import { LabellingValue } from "@/contracts/shared/library/values";
import { Button } from "@/components/ui/button";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import type { EditShape } from "@/units/internal-ui/library/edits";
import { fieldText, LABELLING_FIELDS } from "@/units/internal-ui/library/fields";
import { itemStart, toItemRow, type ItemRow } from "@/units/internal-ui/library/items";
import { OneItemForm } from "@/units/internal-ui/library/OneItemForm";
import { fieldLabel } from "@/units/internal-ui/library/problems";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { t } from "@/text/catalogue";

/*
 * `/internal/rules/labelling-settings` (internal-ui W6; CN-IU5; code-generation Step 23), domain
 * admins only: the settings in force with their provenance, and "Change the settings" (a `replace`
 * of the one `settings` item, flat `after`). While no settings are stored (`NOT_FOUND`), the page
 * says so and the form adds them.
 */
export const LABELLING_PATH = "/internal/rules/labelling-settings";

export const LABELLING_SHAPE: EditShape = Object.freeze({
  targetType: "labelling-settings",
  fields: LABELLING_FIELDS,
  withUnit: false,
  flat: true,
  valueSchema: LabellingValue,
});

export function LabellingSettingsPage({
  staffId,
  client = tabClient(),
}: {
  readonly staffId: string;
  readonly client?: ApiClient;
}) {
  const data = useApiData<unknown>("GET /rules/labelling-settings", {}, client);
  const [open, setOpen] = useState(false);
  if (data.status === "loading") {
    return (
      <p role="status" data-testid="load-state-loading">
        {t("common.loading")}
      </p>
    );
  }
  const notSet = data.status === "error" && data.error.code === "NOT_FOUND";
  if (data.status === "error" && !notSet) {
    if (data.error.kind === "session-ended") return <SessionEnded pagePath={LABELLING_PATH} />;
    return (
      <section className="flex flex-col gap-3" data-testid="load-state-failed">
        <h1 className="text-2xl font-semibold">{t("internal.labelling.heading")}</h1>
        <ErrorSummary error={data.error} />
        <div>
          <Button variant="secondary" onClick={data.reload}>
            {t("internal.try-again")}
          </Button>
        </div>
      </section>
    );
  }
  const row: ItemRow | undefined =
    data.status === "ready" ? toItemRow(data.data, false) : undefined;
  return (
    <section className="flex flex-col gap-4" data-testid="labelling-settings">
      <h1 className="text-2xl font-semibold">{t("internal.labelling.heading")}</h1>
      {row ? (
        <dl
          className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-2"
          data-testid="labelling-facts"
        >
          {LABELLING_FIELDS.map((f) => (
            <div key={f.name} className="contents">
              <dt className="font-medium">{fieldLabel(f.name)}</dt>
              <dd className="whitespace-pre-line">
                {row.value[f.name] === undefined
                  ? t("internal.form.none")
                  : fieldText(f, row.value[f.name])}
              </dd>
            </div>
          ))}
          <div className="contents">
            <dt className="font-medium">{t("internal.field.version")}</dt>
            <dd>{row.revision}</dd>
          </div>
          <div className="contents">
            <dt className="font-medium">{t("internal.field.owner")}</dt>
            <dd>{row.owner}</dd>
          </div>
          <div className="contents">
            <dt className="font-medium">{t("internal.field.review-date")}</dt>
            <dd>
              <DateTime value={row.reviewDate} dateOnly />
            </dd>
          </div>
        </dl>
      ) : (
        <p data-testid="labelling-not-set">{t("internal.labelling.not-set")}</p>
      )}
      {open ? (
        <OneItemForm
          shape={LABELLING_SHAPE}
          operations={row ? ["replace"] : ["add"]}
          {...(row ? { start: itemStart(row) } : {})}
          defaultOwner={staffId}
          proposeKey="PUT /rules/labelling-settings"
          pagePath={LABELLING_PATH}
          client={client}
          onClose={() => setOpen(false)}
        />
      ) : (
        <div>
          <Button variant="secondary" onClick={() => setOpen(true)}>
            {t("internal.labelling.edit")}
          </Button>
        </div>
      )}
    </section>
  );
}
