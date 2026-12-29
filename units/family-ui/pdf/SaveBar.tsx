"use client";
// The save action (family-ui code generation Step 41; W16 step 5, W20, W22 step 1, W25 step 1;
// BR7.2 to BR7.5): "Save or share" below 1024 px and "Download" from 1024 px, shown only once a full
// report has every part ready. A newer revision than the one saved in this tab adds "Your report
// changed after you saved it. Save it again?". The tap builds the device PDF through `SaveFlow`
// (the dispute pack and the family's edited letters included, BR7.9); nothing is sent to anyone
// (ADR-007). The same bar sits under the report's title, beside the desk summary, on the letters
// screen, first on M10 and inside the Discard and Finish reminders.
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/contracts/types/shapes";
import { t, type TextKey } from "@/text/catalogue";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import type { JourneyState } from "@/units/family-ui/journey/store";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { useWide } from "@/units/family-ui/parts/useWide";
import { useSaveFlow, type LoadPdf } from "./SaveFlow";
import type { PdfOptions } from "./steps";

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

/**
 * What the report PDF adds from the store (BR7.9): the dispute pack when it was read for the
 * revision shown, and the family's edited letter bodies.
 */
export function pdfOptionsOf(state: JourneyState, report: ReportContent): PdfOptions {
  const pack =
    state.disputePack?.revision === report.revision ? state.disputePack.disputePack : undefined;
  const editedLetters = Object.fromEntries(
    Object.entries(state.letters).flatMap(([type, memo]) =>
      memo.edited !== undefined ? [[type, memo.edited]] : [],
    ),
  );
  return {
    ...(pack ? { disputePack: pack } : {}),
    ...(Object.keys(editedLetters).length > 0 ? { editedLetters } : {}),
  };
}

/** The wording of each place the bar sits. */
export type SaveBarVariant = "report" | "finish" | "reminder";

const LABELS: Readonly<Record<SaveBarVariant, { phone: TextKey; wide: TextKey; note?: TextKey }>> =
  {
    report: {
      phone: "family.report.save-or-share",
      wide: "family.report.download",
      note: "family.report.save-note",
    },
    finish: {
      phone: "family.finish.save-or-share",
      wide: "family.finish.download",
      note: "family.finish.save-note",
    },
    reminder: { phone: "family.session.save-first", wide: "family.session.download-first" },
  };

/** The props of a save bar. */
export interface SaveBarProps {
  readonly testIdPrefix?: string;
  readonly variant?: SaveBarVariant;
  /** Moves focus to the save action when the bar first shows (M10's first focus target). */
  readonly focusOnShow?: boolean;
  /** Called after the file was handed over (the reminders return to their question). */
  readonly onSaved?: () => void;
  /** For tests: the PDF module loader. */
  readonly loadPdf?: LoadPdf;
}

/** The save action, its note, the "Preparing" message, the Share button and the outcome. */
export function SaveBar({
  testIdPrefix = "report",
  variant = "report",
  focusOnShow = false,
  onSaved,
  loadPdf,
}: SaveBarProps) {
  const { state, dispatch } = useJourney();
  const wide = useWide();
  const report = state.report;
  const ready = saveReady(report);
  const revision = report?.revision;
  const flow = useSaveFlow({
    allowShare: true,
    wide,
    ...(loadPdf ? { loadPdf } : {}),
    onSaved: () => {
      if (revision !== undefined) dispatch({ type: "saved", revision });
      onSaved?.();
    },
  });
  const bar = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focusOnShow || !ready || focused.current) return;
    focused.current = true;
    bar.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [focusOnShow, ready]);

  if (!ready) return null;
  const saved = state.save.savedRevision;
  const outOfDate = saved !== undefined && saved < report.revision;
  const labels = LABELS[variant];
  const { phase } = flow;
  const building = phase.kind === "building";

  return (
    <div ref={bar} className="mt-4" data-testid={`${testIdPrefix}-save-bar`}>
      {outOfDate ? (
        <p className="font-semibold" data-testid={`${testIdPrefix}-save-out-of-date`}>
          {t("family.report.changed-after-save")}
        </p>
      ) : null}
      <Button
        className="mt-2 w-full lg:w-auto"
        onClick={() => {
          if (building) return;
          void flow.start({ kind: "report", report, options: pdfOptionsOf(state, report) });
        }}
        aria-disabled={building ? true : undefined}
        data-testid={`${testIdPrefix}-download-pdf`}
      >
        {t(wide ? labels.wide : labels.phone)}
      </Button>
      {labels.note ? (
        <p className="mt-2 text-sm" data-testid={`${testIdPrefix}-save-note`}>
          {t(labels.note)}
        </p>
      ) : null}
      <StatusRegion
        visible={building && phase.preparing}
        text={building && phase.preparing ? t("family.pdf.preparing") : ""}
        testId={`${testIdPrefix}-pdf-preparing`}
      />
      {phase.kind === "share" ? (
        <Button
          variant="secondary"
          className="mt-2 w-full"
          onClick={() => void flow.share()}
          data-testid={`${testIdPrefix}-share`}
        >
          {t("family.pdf.share")}
        </Button>
      ) : null}
      {phase.kind === "saved" ? (
        <p role="status" className="mt-2" data-testid={`${testIdPrefix}-pdf-notice`}>
          {t("family.pdf.ready")}
        </p>
      ) : null}
      {phase.kind === "failed" ? (
        <div role="alert" className="mt-2" data-testid={`${testIdPrefix}-pdf-notice`}>
          <p className="font-medium text-destructive">
            {t(phase.reason === "load" ? "family.pdf.load-failed" : "family.pdf.build-failed")}
          </p>
          <Button
            variant="secondary"
            className="mt-2"
            onClick={() =>
              void flow.start({ kind: "report", report, options: pdfOptionsOf(state, report) })
            }
            data-testid={`${testIdPrefix}-pdf-try-again`}
          >
            {t("family.common.try-again")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
