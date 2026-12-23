"use client";

import { useCallback, useEffect, useState } from "react";
import {
  tabClient,
  type ApiClient,
  type CallFailure,
  type CallOptions,
} from "@/units/internal-ui/api/ApiClient";
import type { OperationKey } from "@/units/internal-ui/api/operationKeys";

/*
 * Loads one read for a page (internal-ui security-design section 6; code-generation Step 17). The
 * answer lives in React state only, never in browser storage (NFR8.1). A newer load or leaving the
 * page aborts the older one, so a late answer never overwrites a newer one.
 */

/** The state of one read. */
export type ApiData<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: CallFailure };

type Settled<T> = { readonly request: string; readonly base: string } & (
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: CallFailure }
);

/** The read, with `reload` for "Try again". */
export function useApiData<T>(
  key: OperationKey,
  options: Omit<CallOptions, "signal" | "body"> = {},
  client: ApiClient = tabClient(),
): ApiData<T> & { readonly reload: () => void } {
  const [round, setRound] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | undefined>(undefined);
  // The options are compared by their JSON, so a new object with the same values loads nothing.
  const wanted = JSON.stringify(options);
  const base = `${key} ${wanted}`;
  const request = `${base} ${round}`;

  useEffect(() => {
    const controller = new AbortController();
    const parsed = JSON.parse(wanted) as Omit<CallOptions, "signal" | "body">;
    void client.call<T>(key, { ...parsed, signal: controller.signal }).then((answer) => {
      if (controller.signal.aborted) return;
      setSettled(
        answer.ok
          ? { request, base, status: "ready", data: answer.data }
          : { request, base, status: "error", error: answer },
      );
    });
    return () => controller.abort();
  }, [client, key, wanted, request, base]);

  const reload = useCallback(() => setRound((n) => n + 1), []);
  // A reload of the same read keeps showing the last data until the new answer arrives, so an
  // action's result line is not lost while the page reads again (section 8: Ready -> Loading).
  const kept = settled?.base === base && settled.status === "ready" ? settled : undefined;
  if (!settled || settled.request !== request) {
    return kept ? { status: "ready", data: kept.data, reload } : { status: "loading", reload };
  }
  return settled.status === "ready"
    ? { status: "ready", data: settled.data, reload }
    : { status: "error", error: settled.error, reload };
}
