"use client";

import { useState } from "react";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { downloadText } from "@/units/internal-ui/csv/download";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/rules/tools` (internal-ui W8; frontend-components RuleToolsPage; code-generation Step
 * 25), ops only. "Run the declaration sync" (step-up) shows the counts added, retired and revived
 * and the new version, or "Nothing differs". "Download the rule snapshot" (step-up) saves the file
 * the API answers, under the name it gives; nothing is kept by the page. Neither keeps any field
 * across the step-up.
 */
export const TOOLS_PATH = "/internal/rules/tools";
export const SYNC_ACTION = "POST /rules/declaration-sync";
export const SNAPSHOT_ACTION = "GET /rules/snapshot-export";

/** The sync's result line. */
export function syncLine(data: unknown): string {
  const d = (data ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : 0);
  const added = n(d.added);
  const retired = n(d.retired);
  const revived = n(d.revived);
  if (typeof d.ruleLibraryVersion !== "string" || added + retired + revived === 0) {
    return t("internal.tools.nothing");
  }
  return tf("internal.tools.synced", { added, retired, revived, version: d.ruleLibraryVersion });
}

/** The file name of a `Content-Disposition` answer, or the snapshot's default name. */
export function attachmentName(header: string | null): string {
  const found = /filename="([A-Za-z0-9._-]{1,100})"/.exec(header ?? "")?.[1];
  return found ?? "rule-snapshot.json";
}

export function RuleToolsPage({
  client = tabClient(),
  navigate,
  download = downloadText,
}: {
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly download?: typeof downloadText;
}) {
  const sync = useStepUp(TOOLS_PATH, SYNC_ACTION, navigate);
  const snapshot = useStepUp(TOOLS_PATH, SNAPSHOT_ACTION, navigate);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={TOOLS_PATH} />;
  return (
    <section className="flex flex-col gap-6" data-testid="rule-tools">
      <h1 className="text-2xl font-semibold">{t("internal.tools.heading")}</h1>
      <ActionPanel
        testId="sync-panel"
        label={t("internal.tools.sync")}
        {...(sync.kept ? { notice: t("internal.step-up.confirmed") } : {})}
        doneText={(answer) => syncLine(answer.data)}
        run={() => client.call(SYNC_ACTION)}
        onStepUp={() => sync.go({})}
        onSessionEnded={() => setEnded(true)}
      >
        <p>{t("internal.tools.sync-hint")}</p>
      </ActionPanel>
      <ActionPanel
        testId="snapshot-panel"
        label={t("internal.tools.snapshot")}
        {...(snapshot.kept ? { notice: t("internal.step-up.confirmed") } : {})}
        doneText={t("internal.tools.downloaded")}
        run={() => client.call(SNAPSHOT_ACTION)}
        onDone={(answer) =>
          download(
            JSON.stringify(answer.data, null, 2),
            attachmentName(answer.headers.get("Content-Disposition")),
            "application/json",
          )
        }
        onStepUp={() => snapshot.go({})}
        onSessionEnded={() => setEnded(true)}
      >
        <p>{t("internal.tools.snapshot-hint")}</p>
      </ActionPanel>
    </section>
  );
}
