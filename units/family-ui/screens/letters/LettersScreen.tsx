"use client";
// M9 Letters and next steps (W21; US5.10 part, US6.3; BR8.1 to BR8.3, BR9.8; BR11.2). The offered
// letters in their order, each generated when opened; the NPPA pointer only when the report has
// one; the escalation ladder, the after-payment statement, "We never contact the hospital or
// anyone else for you." (AC6.3.2, from family-ui's catalogue), "What to do next time" with the
// tips as given, the complex note, "Add a dispute pack to my download" (`GET
// /report?disputePack=true` when ticked, held in memory, BR7.9) and the save action. The device
// wording check (`checkWording`) is loaded with `import()` when this screen mounts, so its chunk
// is on this route only. Nothing is sent when a letter is edited (S26).
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isReportContent } from "@/units/family-ui/api/guards";
import { ensureReport } from "@/units/family-ui/journey/ensureReport";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { CheckField } from "@/units/family-ui/parts/CheckField";
import { SaveBar } from "@/units/family-ui/pdf/SaveBar";
import { ParagraphText } from "@/units/family-ui/report/ParagraphText";
import { LetterEditor, type WordingCheck } from "./LetterEditor";

/** Loads the device wording check (findings-report's `checkWording`); tests pass their own. */
export interface LoadWordingCheck {
  (): Promise<WordingCheck>;
}

const loadCheckWording: LoadWordingCheck = () =>
  import("@/units/findings-report/checkWording").then((m) => m.checkWording);

type Load = "loading" | "ready" | "failed";

/** The props of the screen; `loadCheck` is for tests. */
export interface LettersScreenProps {
  readonly loadCheck?: LoadWordingCheck;
}

/** M9. */
export function LettersScreen({ loadCheck = loadCheckWording }: LettersScreenProps) {
  const router = useRouter();
  const { state, dispatch, loaders } = useJourney();
  const report = state.report;
  const [load, setLoad] = useState<Load>(report ? "ready" : "loading");
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<WordingCheck | undefined>();
  const [packError, setPackError] = useState(false);
  const [packBusy, setPackBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useScreenMarks(report !== undefined);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  // The wording check's chunk, loaded when the screen mounts (BR11.2).
  useEffect(() => {
    let live = true;
    void loadCheck().then(
      (fn) => live && setCheck(() => fn),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadCheck]);

  // A direct load or a reload learns the report from the server (BR7.11).
  useEffect(() => {
    if (report) return;
    let live = true;
    void ensureReport(loaders).then((found) => {
      if (!live) return;
      if (found.hasReport) return setLoad("ready");
      if (found.failed === "GATE_NOT_PASSED")
        return familyGo(router, "/consent", { replace: true });
      if (found.failed === undefined) return familyGo(router, "/report", { replace: true });
      setLoad("failed");
    });
    return () => {
      live = false;
    };
  }, [report, loaders, router, attempt]);

  async function toggleDisputePack(on: boolean) {
    setPackError(false);
    if (!on) return dispatch({ type: "dispute-pack" });
    setPackBusy(true);
    try {
      const { value } = await api("GET", "/api/report?disputePack=true", {
        guard: isReportContent,
      });
      dispatch({ type: "dispute-pack", report: value });
    } catch {
      setPackError(true);
    } finally {
      setPackBusy(false);
    }
  }

  const next = report?.nextSteps;
  return (
    <section aria-labelledby="letters-heading" data-testid="letters-screen">
      <Button
        variant="secondary"
        onClick={() => familyGo(router, "/report")}
        data-testid="letters-back"
      >
        {t("family.letters.back")}
      </Button>
      <h1
        id="letters-heading"
        ref={heading}
        tabIndex={-1}
        className="mt-4 text-2xl font-semibold"
        data-testid="letters-heading"
      >
        {t("family.letters.heading")}
      </h1>
      {load === "loading" && !report ? <p className="mt-4">{t("family.common.loading")}</p> : null}
      {load === "failed" && !report ? (
        <AlertBox
          tone="error"
          text={t("family.common.load-failed")}
          testId="letters-load-failed"
          action={{
            label: t("family.common.try-again"),
            testId: "letters-load-try-again",
            onClick: () => {
              setLoad("loading");
              setAttempt((n) => n + 1);
            },
          }}
        />
      ) : null}
      {report && next ? (
        <div className="lg:grid lg:grid-cols-2 lg:gap-8">
          <div>
            <h2 className="mt-6 text-xl font-semibold">{t("family.letters.letters-heading")}</h2>
            {next.state === "still-checking" ? (
              <p className="mt-2">{t("family.report.still-checking")}</p>
            ) : (
              <ul className="mt-2 space-y-2" data-testid="letters-list">
                {[...next.letters]
                  .sort((a, b) => a.order - b.order)
                  .map((offer) => (
                    <LetterEditor
                      key={offer.letterType}
                      letterType={offer.letterType}
                      title={offer.title}
                      check={check}
                    />
                  ))}
              </ul>
            )}
            {next.nppaPointer ? (
              <ParagraphText paragraph={next.nppaPointer} className="mt-4" testId="letters-nppa" />
            ) : null}
          </div>
          <div>
            <h2 className="mt-6 text-xl font-semibold">{t("family.letters.ladder-heading")}</h2>
            <ol className="mt-2 list-decimal space-y-2 pl-5" data-testid="letters-ladder">
              {next.ladder.steps.map((step) => (
                <li key={step.step}>
                  <p className="font-semibold">{step.whoText}</p>
                  <p>{step.deadlineText}</p>
                  {step.whenApplicable ? <p className="text-sm">{step.whenApplicable}</p> : null}
                </li>
              ))}
            </ol>
            <ParagraphText paragraph={next.ladder.afterPaymentStatement} className="mt-4" />
            <p className="mt-4 font-semibold" data-testid="letters-no-contact">
              {t("family.letters.no-contact")}
            </p>
            {next.nextTimeTips.length > 0 ? (
              <>
                <h2 className="mt-6 text-xl font-semibold">{t("family.letters.next-time")}</h2>
                <ul className="mt-2 list-disc space-y-1 pl-5" data-testid="letters-tips">
                  {next.nextTimeTips.map((tip, i) => (
                    <li key={i}>
                      <ParagraphText paragraph={tip} />
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {next.complexNote ? (
              <ParagraphText
                paragraph={next.complexNote}
                className="mt-4"
                testId="letters-complex"
              />
            ) : null}
            <CheckField
              id="letters-dispute-pack"
              label={t("family.letters.dispute-pack")}
              checked={state.disputePack !== undefined || packBusy}
              error={packError ? t("family.common.something-wrong") : undefined}
              onChange={(on) => void toggleDisputePack(on)}
              testId="letters-dispute-pack"
            />
            <SaveBar testIdPrefix="letters" />
          </div>
        </div>
      ) : null}
    </section>
  );
}
