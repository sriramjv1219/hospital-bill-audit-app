"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/units/internal-ui/api/ApiClient";
import {
  DRAFT_SAVE_INTERVAL_MS,
  DraftSaver,
  type DraftStatus,
} from "@/units/internal-ui/labelling/draftSaver";

/*
 * `useLabelDraft(testBillId)` (internal-ui frontend-components; W9 steps 5 and 9; code-generation
 * Step 35): the draft saver of one label page. The minute timer calls `tick`, which never doubles a
 * save in flight; `pagehide` sends the small leaving save; `beforeunload` asks before leaving only
 * while there are unsaved changes. `build` is read when a save runs, so the draft is built from the
 * form's state off the keystroke path. Nothing is written to browser storage.
 */
export function useLabelDraft({
  client,
  testBillId,
  start,
  build,
  intervalMs = DRAFT_SAVE_INTERVAL_MS,
  target = typeof window === "undefined" ? undefined : window,
}: {
  readonly client: ApiClient;
  readonly testBillId: string;
  readonly start: { readonly revision: number; readonly savedAt?: string };
  readonly build: () => unknown;
  readonly intervalMs?: number;
  readonly target?: Pick<Window, "addEventListener" | "removeEventListener">;
}) {
  const [status, setStatus] = useState<DraftStatus>(() =>
    start.savedAt ? { kind: "saved", at: start.savedAt } : { kind: "none" },
  );
  const [saver] = useState(() => new DraftSaver(client, testBillId, start, setStatus));
  const buildRef = useRef(build);
  useEffect(() => {
    buildRef.current = build;
  }, [build]);

  useEffect(() => {
    const id = setInterval(() => void saver.tick(() => buildRef.current()), intervalMs);
    return () => clearInterval(id);
  }, [saver, intervalMs]);

  useEffect(() => {
    if (!target) return;
    const leaving = () => {
      saver.leave(() => buildRef.current());
    };
    const asking = (event: BeforeUnloadEvent) => {
      if (!saver.dirty || saver.isStopped) return;
      event.preventDefault();
      // Older browsers need a value; every browser shows its own fixed wording.
      event.returnValue = "";
    };
    target.addEventListener("pagehide", leaving);
    target.addEventListener("beforeunload", asking as EventListener);
    return () => {
      target.removeEventListener("pagehide", leaving);
      target.removeEventListener("beforeunload", asking as EventListener);
    };
  }, [saver, target]);

  return {
    status,
    saver,
    changed: () => saver.changed(),
    saveNow: () => void saver.save(() => buildRef.current()),
    discard: () => saver.discard(),
  };
}
