"use client";

import { useEffect, useState } from "react";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { POLL_MS, toExportView, type ExportViewState } from "@/units/internal-ui/quality/exports";

/*
 * The export poller (internal-ui W19 step 1; NFR1.6; performance-design section 5; code-generation
 * Step 43). It reads `GET exports/{id}` once when an export is opened, then every 10 s only while
 * the state is "building" and the page is visible (`document.visibilityState`). A hidden page
 * stops the timer; becoming visible again while building starts it again. Any other state, a
 * refusal or leaving the page stops it for good. No other page polls.
 */

/** What the poller needs from the page; tests pass a fake document and their own timers. */
export interface PollerDeps {
  readonly doc?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

/** The poller's answer. */
export interface ExportState {
  readonly view?: ExportViewState;
  readonly error?: CallFailure;
  readonly reads: number;
}

export function useExportState(
  exportId: string | undefined,
  client: ApiClient = tabClient(),
  deps: PollerDeps = {},
): ExportState {
  const [state, setState] = useState<ExportState & { readonly of?: string }>({ reads: 0 });
  const { doc, setTimer, clearTimer } = deps;

  useEffect(() => {
    if (exportId === undefined) return;
    const page = doc ?? document;
    const startTimer = setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms));
    const stopTimer =
      clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
    let stopped = false;
    let building = false;
    let reading = false;
    let timer: unknown;
    let reads = 0;

    const schedule = () => {
      if (stopped || !building || reading || timer !== undefined) return;
      if (page.visibilityState !== "visible") return;
      timer = startTimer(() => {
        timer = undefined;
        void read();
      }, POLL_MS);
    };

    const read = async () => {
      reading = true;
      reads += 1;
      const answer = await client.call("GET /exports/{exportId}", { params: { exportId } });
      reading = false;
      if (stopped) return;
      if (!answer.ok) {
        building = false;
        setState({ of: exportId, error: answer, reads });
        return;
      }
      const view = toExportView(answer.data);
      building = view?.state === "building";
      setState({ of: exportId, ...(view ? { view } : {}), reads });
      schedule();
    };

    const onVisibility = () => {
      if (page.visibilityState === "visible") {
        schedule();
      } else if (timer !== undefined) {
        stopTimer(timer);
        timer = undefined;
      }
    };

    page.addEventListener("visibilitychange", onVisibility);
    void read();
    return () => {
      stopped = true;
      if (timer !== undefined) stopTimer(timer);
      page.removeEventListener("visibilitychange", onVisibility);
    };
  }, [exportId, client, doc, setTimer, clearTimer]);

  // An answer for an export that is no longer open is not shown.
  if (exportId === undefined || state.of !== exportId) return { reads: 0 };
  return {
    ...(state.view ? { view: state.view } : {}),
    ...(state.error ? { error: state.error } : {}),
    reads: state.reads,
  };
}
