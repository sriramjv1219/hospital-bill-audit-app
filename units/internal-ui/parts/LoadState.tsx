"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ApiData } from "@/units/internal-ui/api/useApiData";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { t } from "@/text/catalogue";

/*
 * The data states of a page (internal-ui functional-spec section 8): loading, then the page's own
 * content, or a failure with the catalogue text and "Try again", or the session-ended line. The
 * form a page holds is outside this part, so a failed reload keeps what was typed.
 */
export function LoadState<T>({
  data,
  pagePath,
  children,
}: {
  readonly data: ApiData<T> & { readonly reload: () => void };
  readonly pagePath: string;
  readonly children: (value: T) => ReactNode;
}) {
  if (data.status === "loading") {
    return (
      <p role="status" data-testid="load-state-loading">
        {t("common.loading")}
      </p>
    );
  }
  if (data.status === "error") {
    if (data.error.kind === "session-ended") return <SessionEnded pagePath={pagePath} />;
    return (
      <div className="flex flex-col gap-3" data-testid="load-state-failed">
        <ErrorSummary error={data.error} />
        <div>
          <Button variant="secondary" onClick={data.reload}>
            {t("internal.try-again")}
          </Button>
        </div>
      </div>
    );
  }
  return <>{children(data.data)}</>;
}
