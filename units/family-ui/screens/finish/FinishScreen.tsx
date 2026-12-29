"use client";
// M10 Before you go (family-ui code generation Step 42; W22; US7.1, US7.2 family part, US6.3;
// BR7.6, BR9.5, BR9.6, BR12.2, BR2.10; S27, S37; AC7.1.1 to AC7.1.5). The report comes from the
// store or `ensureReport()` (a reload learns it from the server, BR7.11); `GET /case` gives the
// payment mode. The save action is the first focus target. The storage question shows only for a
// full report, with two equal buttons and none chosen (a 403 hides it; no answer counts as no).
// The Insurance Check shows only for a cashless or reimbursement stay. "Finish" first reminds an
// unsaved or out-of-date report, then `POST /session/finish`; once it answers, the other tabs are
// told ("ended") and the tab ends with the Done view. On a failure nothing is posted. Nothing is
// ever sent on the family's behalf to anyone (US6.3).
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { CaseView } from "@/contracts/types/shapes";
import { t } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isCaseView, isEndedResponse } from "@/units/family-ui/api/guards";
import { ensureReport } from "@/units/family-ui/journey/ensureReport";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { hasFullReport, reportUnsaved } from "@/units/family-ui/journey/selectors";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import type { LoadPdf } from "@/units/family-ui/pdf/SaveFlow";
import { SaveBar } from "@/units/family-ui/pdf/SaveBar";

/** The payment modes that offer the Insurance Check (W22 step 3). */
const INSURED: ReadonlySet<string> = new Set(["cashless", "reimbursement"]);

/** True when the case's payment mode offers the Insurance Check (S27: self-pay does not). */
export function offersInsuranceCheck(caseView: CaseView | undefined): boolean {
  const mode = caseView?.paymentMode?.value;
  return mode !== undefined && INSURED.has(mode);
}

/** Where the storage question stands. */
type Storage = "asking" | "busy" | "answered" | "hidden" | "failed";
/** Where the Insurance Check stands. */
type Insurance = "offered" | "busy" | "noted" | "failed";

/** The props of M10; `loadPdf` is for tests. */
export interface FinishScreenProps {
  readonly loadPdf?: LoadPdf;
}

/** M10. */
export function FinishScreen({ loadPdf }: FinishScreenProps) {
  const router = useRouter();
  const { state, dispatch, loaders, endByFamily } = useJourney();
  const report = state.report;
  const [loaded, setLoaded] = useState(report !== undefined);
  const [storage, setStorage] = useState<Storage>("asking");
  const [insurance, setInsurance] = useState<Insurance>("offered");
  const [reminding, setReminding] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishFailed, setFinishFailed] = useState(false);
  useScreenMarks(loaded);

  // A direct load or a reload learns the report from the server (BR7.11, S37).
  useEffect(() => {
    if (report) return;
    let live = true;
    void ensureReport(loaders).then((found) => {
      if (!live) return;
      if (found.failed === "GATE_NOT_PASSED")
        return familyGo(router, "/consent", { replace: true });
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [report, loaders, router]);

  // The payment mode for the Insurance Check (W22 step 3).
  useEffect(() => {
    if (state.caseView) return;
    let live = true;
    void api("GET", "/api/case", { guard: isCaseView }).then(
      ({ value }) => live && dispatch({ type: "case-view", caseView: value }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [state.caseView, dispatch]);

  async function answerStorage(keep: boolean) {
    setStorage("busy");
    try {
      await api("POST", "/api/storage-consent", { body: { keep } });
      setStorage("answered");
    } catch (error) {
      // A 403: the question is not open for this check, so it is hidden (W22 step 2).
      setStorage(isFamilyError(error) && error.status === 403 ? "hidden" : "failed");
    }
  }

  async function wantInsurance() {
    setInsurance("busy");
    try {
      await api("POST", "/api/insurance-interest");
      setInsurance("noted");
    } catch {
      setInsurance("failed");
    }
  }

  async function finish() {
    if (finishing) return;
    setFinishing(true);
    setFinishFailed(false);
    let deleted: boolean;
    try {
      deleted = (await api("POST", "/api/session/finish", { guard: isEndedResponse })).value
        .deleted;
    } catch {
      setFinishing(false);
      return setFinishFailed(true);
    }
    endByFamily(deleted ? "done" : "done-deleting");
  }

  function onFinish() {
    if (reportUnsaved(state)) return setReminding(true);
    void finish();
  }

  const full = hasFullReport(state);
  const unsaved = reportUnsaved(state);
  const storageShown = full && storage !== "hidden";
  return (
    <section aria-labelledby="finish-heading" data-testid="finish-screen">
      <h1 id="finish-heading" className="text-2xl font-semibold">
        {t("family.finish.heading")}
      </h1>
      <StatusRegion text={loaded ? "" : t("family.common.loading")} />
      <SaveBar
        testIdPrefix="finish"
        variant="finish"
        focusOnShow
        {...(loadPdf ? { loadPdf } : {})}
      />

      {storageShown ? (
        <section
          aria-labelledby="finish-storage-heading"
          className="mt-8"
          data-testid="finish-storage"
        >
          <h2 id="finish-storage-heading" className="text-xl font-semibold">
            {t("family.finish.storage-heading")}
          </h2>
          <p className="mt-2">{t("family.finish.storage-body")}</p>
          {storage === "answered" ? (
            <p className="mt-3" role="status" data-testid="finish-storage-thanks">
              {t("family.finish.storage-thanks")}
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-2 gap-3 sm:max-w-[28rem]">
              <Button
                variant="secondary"
                onClick={() => void answerStorage(true)}
                aria-disabled={storage === "busy" ? true : undefined}
                data-testid="finish-storage-yes"
              >
                {t("family.finish.storage-yes")}
              </Button>
              <Button
                variant="secondary"
                onClick={() => void answerStorage(false)}
                aria-disabled={storage === "busy" ? true : undefined}
                data-testid="finish-storage-no"
              >
                {t("family.finish.storage-no")}
              </Button>
            </div>
          )}
          {storage === "failed" ? (
            <AlertBox
              tone="error"
              text={t("family.common.something-wrong")}
              testId="finish-storage-failed"
            />
          ) : null}
        </section>
      ) : null}

      {offersInsuranceCheck(state.caseView) ? (
        <section
          aria-labelledby="finish-insurance-heading"
          className="mt-8"
          data-testid="finish-insurance"
        >
          <h2 id="finish-insurance-heading" className="text-xl font-semibold">
            {t("family.finish.insurance-heading")}
          </h2>
          {insurance === "noted" ? (
            <p className="mt-2" role="status" data-testid="finish-insurance-thanks">
              {t("family.finish.insurance-thanks")}
            </p>
          ) : (
            <Button
              variant="secondary"
              className="mt-3"
              onClick={() => void wantInsurance()}
              aria-disabled={insurance === "busy" ? true : undefined}
              data-testid="finish-insurance-want"
            >
              {t("family.finish.insurance")}
            </Button>
          )}
          <p className="mt-2 text-muted-foreground">{t("family.finish.insurance-no-contact")}</p>
          {insurance === "failed" ? (
            <AlertBox
              tone="error"
              text={t("family.common.something-wrong")}
              testId="finish-insurance-failed"
            />
          ) : null}
        </section>
      ) : null}

      {finishFailed ? (
        <AlertBox tone="error" text={t("family.common.something-wrong")} testId="finish-failed" />
      ) : null}
      <Button
        className="mt-8"
        onClick={onFinish}
        aria-disabled={finishing ? true : undefined}
        data-testid="finish-finish"
      >
        {t("family.finish.finish")}
      </Button>

      <AlertDialog
        open={reminding}
        onOpenChange={(next) => {
          if (!next && !finishing) setReminding(false);
        }}
      >
        <AlertDialogContent data-testid="finish-reminder">
          <AlertDialogTitle>{t("family.finish.finish")}</AlertDialogTitle>
          <AlertDialogDescription data-testid="finish-reminder-text">
            {t("family.finish.unsaved")}
          </AlertDialogDescription>
          <SaveBar
            testIdPrefix="finish-reminder-save"
            variant="reminder"
            {...(loadPdf ? { loadPdf } : {})}
          />
          {finishFailed ? (
            <AlertBox
              tone="error"
              text={t("family.common.something-wrong")}
              testId="finish-reminder-failed"
            />
          ) : null}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <AlertDialogCancel data-testid="finish-reminder-cancel" disabled={finishing}>
              {t("family.common.cancel")}
            </AlertDialogCancel>
            <Button
              variant={unsaved ? "secondary" : "primary"}
              onClick={() => void finish()}
              aria-disabled={finishing ? true : undefined}
              data-testid="finish-reminder-confirm"
            >
              {t(unsaved ? "family.finish.without-saving" : "family.finish.finish")}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
