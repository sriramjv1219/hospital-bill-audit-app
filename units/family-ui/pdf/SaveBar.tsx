"use client";
// The save action under the report's title (BR7.2, BR7.5; W16 step 5): "Save or share" below 1024
// px and "Download" from 1024 px, with "Save a copy now. We can't send it to you later.", shown only
// once a full report has every part ready. A newer revision than the one saved in this tab adds
// "Your report changed after you saved it. Save it again?".
//
// Until code generation Step 41 builds the device PDF and the share path, the action uses the
// walking skeleton's text-only writer (`app/_skeleton/pdf.ts`), loaded with `import()` on the tap
// only (plan Q4 A), so the report specs of other units keep their meaning. Step 41 replaces this
// file's writer wiring with `SaveFlow`; nothing is sent to the server either way (ADR-007).
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/contracts/types/shapes";
import { t } from "@/text/catalogue";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useWide } from "@/units/family-ui/parts/useWide";

/** The file name of the skeleton writer's PDF, kept until Step 41 (`bill-check-YYYY-MM-DD.pdf`). */
export const INTERIM_PDF_FILE_NAME = "hospital-bill-check-test-report.pdf";

/** True when a report is full and every part is ready: only then is the save action shown. */
export function saveReady(report: ReportContent | undefined): report is ReportContent {
  if (!report || report.purpose !== "full") return false;
  return [
    report.summary,
    report.billBreakdown,
    report.findingsByCategory,
    report.lineAppendix,
    report.checks,
    report.nextSteps,
    report.billingDeskSummary,
  ].every((part) => part.state === "ready");
}

/** Saves bytes as a file through a temporary object URL, revoked straight after the click. */
export function saveBytes(bytes: Uint8Array, name: string, doc: Document = document): void {
  const url = URL.createObjectURL(
    new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
  );
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The PDF writer's module, as the save action uses it. */
export interface ReportWriter {
  buildReportPdf(report: ReportContent): Uint8Array;
}
/** Loads the writer on the tap. */
export interface LoadWriter {
  (): Promise<ReportWriter>;
}

const loadSkeletonWriter: LoadWriter = () => import("@/app/_skeleton/pdf");

/** The props of a save bar: its test-ID prefix and, for tests, the writer loader. */
export interface SaveBarProps {
  readonly testIdPrefix?: string;
  readonly loadWriter?: LoadWriter;
}

/** The save action, its note and the out-of-date line. */
export function SaveBar({
  testIdPrefix = "report",
  loadWriter = loadSkeletonWriter,
}: SaveBarProps) {
  const { state, dispatch } = useJourney();
  const wide = useWide();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const report = state.report;
  if (!saveReady(report)) return null;
  const saved = state.save.savedRevision;
  const outOfDate = saved !== undefined && saved < report.revision;

  async function save(shown: ReportContent) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const { buildReportPdf } = await loadWriter();
      saveBytes(buildReportPdf(shown), INTERIM_PDF_FILE_NAME);
      // A started download counts as saved for this revision (BR7.5).
      dispatch({ type: "saved", revision: shown.revision });
      setMessage({ ok: true, text: t("report.pdf-ready") });
    } catch {
      setMessage({ ok: false, text: t("family.pdf.build-failed") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4" data-testid={`${testIdPrefix}-save-bar`}>
      {outOfDate ? (
        <p className="font-semibold" data-testid={`${testIdPrefix}-save-out-of-date`}>
          {t("family.report.changed-after-save")}
        </p>
      ) : null}
      <Button
        className="mt-2 w-full lg:w-auto"
        onClick={() => void save(report)}
        aria-disabled={busy ? true : undefined}
        data-testid={`${testIdPrefix}-download-pdf`}
      >
        {t(wide ? "family.report.download" : "family.report.save-or-share")}
      </Button>
      <p className="mt-2 text-sm" data-testid={`${testIdPrefix}-save-note`}>
        {t("family.report.save-note")}
      </p>
      {message ? (
        <p
          role={message.ok ? "status" : "alert"}
          className={message.ok ? "mt-2" : "mt-2 font-medium text-destructive"}
          data-testid={`${testIdPrefix}-pdf-notice`}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
