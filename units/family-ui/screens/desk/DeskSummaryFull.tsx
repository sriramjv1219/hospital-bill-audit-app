"use client";
// M8 Billing Desk Summary full screen (W19; BR7.8; NFR Req R-11; performance design section 8):
// the summary only, in 24 px text, with its h1 and "Close" and no step indicator (OQ-FU9). From
// `/report` it is drawn from memory and makes no request, so it keeps working at the billing desk
// when the connection drops. A direct load or a reload of `/report/desk-summary` learns the report
// through `ensureReport()` (BR7.11) and sets the two timing marks once the summary is drawn.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/contracts/types/shapes";
import { t } from "@/text/catalogue";
import { ensureReport } from "@/units/family-ui/journey/ensureReport";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { DeskItems } from "@/units/family-ui/screens/report/ReportParts";

/** The summary itself, with "Close". Focus moves to its h1 when it is drawn. */
export function DeskSummaryFull({
  report,
  onClose,
}: {
  readonly report: ReportContent;
  readonly onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const desk = report.billingDeskSummary;
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section aria-labelledby="desk-heading" className="text-2xl" data-testid="desk-full">
      <h1
        id="desk-heading"
        ref={heading}
        tabIndex={-1}
        className="text-3xl font-semibold"
        data-testid="desk-heading"
      >
        {desk.heading}
      </h1>
      {desk.state === "still-checking" ? (
        <p className="mt-4">{t("family.report.still-checking")}</p>
      ) : (
        <DeskItems desk={desk} large />
      )}
      <Button className="mt-6" onClick={onClose} data-testid="desk-close">
        {t("family.desk.close")}
      </Button>
    </section>
  );
}

type DirectLoad = "loading" | "ready" | "none" | "failed";

/**
 * `/report/desk-summary` loaded directly (or reloaded): the report is learned from the server when
 * the store holds none, then the summary is drawn. "Close" goes to `/report`, which the tab has
 * not visited in this load, so no history entry of ours is there to go back to.
 */
export function DeskSummaryPage() {
  const router = useRouter();
  const { state, loaders } = useJourney();
  const [load, setLoad] = useState<DirectLoad>(state.report ? "ready" : "loading");
  const [attempt, setAttempt] = useState(0);
  const report = state.report;
  useScreenMarks(report !== undefined);

  useEffect(() => {
    if (report) return;
    let live = true;
    void ensureReport(loaders).then((found) => {
      if (!live) return;
      if (found.hasReport) return setLoad("ready");
      if (found.failed === "GATE_NOT_PASSED")
        return familyGo(router, "/consent", { replace: true });
      // No full report (yet): the report screen says where the check stands (BR5.6).
      if (found.failed === undefined) return familyGo(router, "/report", { replace: true });
      setLoad("failed");
    });
    return () => {
      live = false;
    };
  }, [report, loaders, router, attempt]);

  if (report)
    return <DeskSummaryFull report={report} onClose={() => familyGo(router, "/report")} />;
  if (load === "failed") {
    return (
      <AlertBox
        tone="error"
        text={t("family.common.load-failed")}
        testId="desk-load-failed"
        action={{
          label: t("family.common.try-again"),
          testId: "desk-try-again",
          onClick: () => {
            setLoad("loading");
            setAttempt((n) => n + 1);
          },
        }}
      />
    );
  }
  return <p data-testid="desk-loading">{t("family.common.loading")}</p>;
}
