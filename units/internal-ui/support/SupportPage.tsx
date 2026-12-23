"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { MarkdownView } from "@/units/internal-ui/support/MarkdownView";
import { t } from "@/text/catalogue";

/*
 * `/internal/support` (internal-ui W23; frontend-components SupportPage; US10.4; BR7.1, BR7.2; code-
 * generation Step 45), every staff role: the support material of `GET support-material`, drawn by
 * `MarkdownView` as headings, paragraphs and lists only. The page looks nothing up: no case, session
 * or file is named anywhere (AC10.4.2).
 */
export const SUPPORT_PATH = "/internal/support";

/** The Markdown text of the answer, or an empty text. */
export function materialOf(answer: unknown): string {
  const a =
    typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
  return a.format === "markdown" && typeof a.text === "string" ? a.text : "";
}

export function SupportPage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const data = useApiData<unknown>("GET /support-material", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="support-page">
      <h1 className="text-2xl font-semibold">{t("internal.support.heading")}</h1>
      <LoadState data={data} pagePath={SUPPORT_PATH}>
        {(answer) => {
          const text = materialOf(answer);
          return text === "" ? (
            <p data-testid="support-empty">{t("internal.support.empty")}</p>
          ) : (
            <MarkdownView markdown={text} skipTitle />
          );
        }}
      </LoadState>
    </section>
  );
}
