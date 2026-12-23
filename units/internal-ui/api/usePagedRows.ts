"use client";

import { useCallback, useState } from "react";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import type { OperationKey } from "@/units/internal-ui/api/operationKeys";
import { useApiData, type ApiData } from "@/units/internal-ui/api/useApiData";

/*
 * A list read of 200 rows a page with "Show more" (internal-ui performance-design section 4; code-
 * generation Steps 21 to 27). The first page is a `useApiData` read; each further page is read with
 * the last answer's `next` as `after` and its rows are added below. A new first read (another
 * filter, or a reload) drops the added pages. Rows live in React state only (NFR8.1).
 */

/** The pages read so far, and how to read the next. */
export interface PagedRows<T> {
  readonly first: ApiData<unknown> & { readonly reload: () => void };
  readonly rows: readonly T[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly moreError?: CallFailure;
  readonly more: () => void;
}

export function usePagedRows<T>(
  key: OperationKey,
  query: Readonly<Record<string, string | number | undefined>>,
  rowsOf: (answer: unknown) => T[],
  nextOf: (answer: unknown) => string | undefined,
  client: ApiClient = tabClient(),
): PagedRows<T> {
  const first = useApiData<unknown>(key, { query: { ...query, limit: 200 } }, client);
  const firstData = first.status === "ready" ? first.data : undefined;
  const [extra, setExtra] = useState<{
    readonly of: unknown;
    readonly rows: readonly T[];
    readonly loaded: boolean;
    readonly next?: string;
  }>({ of: undefined, rows: [], loaded: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<CallFailure | undefined>(undefined);
  // Pages added to an older first read are dropped.
  const added =
    extra.of === firstData ? extra : { of: firstData, rows: [] as readonly T[], loaded: false };
  const next = added.loaded ? added.next : firstData !== undefined ? nextOf(firstData) : undefined;

  const more = useCallback(() => {
    if (next === undefined || loadingMore) return;
    setLoadingMore(true);
    setMoreError(undefined);
    void client
      .call<unknown>(key, { query: { ...query, limit: 200, after: next } })
      .then((answer) => {
        setLoadingMore(false);
        if (!answer.ok) {
          setMoreError(answer);
          return;
        }
        const page = rowsOf(answer.data);
        const after = nextOf(answer.data);
        setExtra({
          of: firstData,
          rows: [...added.rows, ...page],
          loaded: true,
          ...(after !== undefined ? { next: after } : {}),
        });
      });
  }, [next, loadingMore, client, key, query, rowsOf, nextOf, firstData, added.rows]);

  const rows = firstData !== undefined ? [...rowsOf(firstData), ...added.rows] : [];
  return {
    first,
    rows,
    hasMore: next !== undefined,
    loadingMore,
    ...(moreError ? { moreError } : {}),
    more,
  };
}
