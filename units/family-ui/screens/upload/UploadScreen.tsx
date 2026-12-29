"use client";
// M3 Add your documents (W4 to W11; US2.2, US2.10, US6.7; BR4.1, BR4.7 to BR4.14; S6, S6a, S8, S40;
// frontend-components M3). On mount it reads the checklist, the file list and, through
// `ensureReport()`, the progress: adding mode only when the progress answers `reportReady`; a
// first run still going shows "Your bill is being checked." with "See progress". Files go through
// the tab's one upload engine, which keeps sending while the page is hidden.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Checklist, Progress } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { errorTextKey, isFamilyError } from "@/units/family-ui/api/errors";
import { isChecklist, isReferenceCodes } from "@/units/family-ui/api/guards";
import { ensureReport } from "@/units/family-ui/journey/ensureReport";
import { FamilyLink } from "@/units/family-ui/journey/FamilyLink";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { isReceived, isUnsettled, type FileRowModel } from "@/units/family-ui/upload/fileStatus";
import { FileRow, type FileRowActions } from "./FileRow";
import {
  AddButtons,
  DocChecklist,
  PagePrompts,
  StayQuestion,
  type PromptActions,
} from "./UploadParts";

type Mode = "first" | "running" | "adding";

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/** The screen's mode from the progress answer (BR4.14; S40). */
export function modeOf(progress: Progress | undefined): Mode {
  if (!progress) return "first";
  return progress.reportReady ? "adding" : "running";
}

/** What "Check my bill" says before it sends anything (W9 step 1; BR4.12). */
export function checkBlocker(rows: readonly FileRowModel[]): string | undefined {
  if (!rows.some((r) => isReceived(r.status))) return t("family.upload.need-bill");
  const waiting = rows.filter((r) => isUnsettled(r.status)).length;
  if (waiting > 0) return tf("family.upload.still-uploading", { count: waiting });
  return undefined;
}

/** The polite announcement for a row that just finished, failed or paused (AC2.10.5, BR4.8). */
function announcementOf(row: FileRowModel): string | undefined {
  const name = row.name ?? t("family.upload.this-file");
  if (row.status.kind === "done" || row.status.kind === "released") {
    return tf("family.upload.announce.done", { name });
  }
  if (row.status.kind === "refused" || row.status.kind === "failed") {
    return tf("family.upload.announce.failed", { name });
  }
  if (row.status.kind === "paused") return tf("family.upload.announce.paused", { name });
  return undefined;
}

/** M3. */
export function UploadScreen() {
  const router = useRouter();
  const journey = useJourney();
  const { state, dispatch, engine, loaders } = journey;
  const rows = state.uploads.files;
  const [checklist, setChecklist] = useState<Checklist | undefined>();
  const [mode, setMode] = useState<Mode>("first");
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const [announcement, setAnnouncement] = useState("");
  const [cameraKey, setCameraKey] = useState<string | undefined>();
  const [betaCodes, setBetaCodes] = useState<readonly string[]>([]);
  const [online, setOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine !== false,
  );
  const [attempt, setAttempt] = useState(0);
  const [stagePicked, setStagePicked] = useState<string | undefined>();
  useScreenMarks(checklist !== undefined);

  /** A gate refusal: the first unmet gate the tab knows (BR1.3). */
  const gateClosed = useCallback(() => {
    if (!journey.state.noticeSeen) return familyGo(router, "/", { replace: true });
    familyGo(router, "/consent");
  }, [journey.state.noticeSeen, router]);

  const focusStay = useCallback(() => {
    document.getElementById("upload-stage-still-in-hospital")?.focus();
    setMessage(t("family.upload.stage-first"));
  }, []);

  const readChecklist = useCallback(async () => {
    try {
      const { value } = await api("GET", "/api/checklist", { guard: isChecklist });
      setChecklist(value);
      return true;
    } catch (error) {
      if (codeOf(error) === "GATE_NOT_PASSED") gateClosed();
      return false;
    }
  }, [gateClosed]);

  // Beta reference codes (W11; BR4.13): behind the beta switch, after a file completes.
  const readBetaCodes = useCallback(async () => {
    if (!state.betaAgreed) return;
    try {
      const { value } = await api("GET", "/api/beta/reference-codes", { guard: isReferenceCodes });
      if (value.referenceCodes.length === 0) return;
      setBetaCodes(value.referenceCodes);
      await api("POST", "/api/beta/reference-codes/shown", {
        body: { referenceCodes: value.referenceCodes },
      });
    } catch {
      // A lost confirm only means the codes are shown again next time.
    }
  }, [state.betaAgreed]);

  useEffect(
    () =>
      engine.setHandlers({
        completed: () => {
          void readChecklist();
          void readBetaCodes();
        },
        status: (row) => {
          const text = announcementOf(row);
          if (text) setAnnouncement(text);
        },
        gateClosed,
        stageRequired: focusStay,
      }),
    [engine, readChecklist, readBetaCodes, gateClosed, focusStay],
  );

  // The reads on mount (and on "Try again"), in parallel.
  useEffect(() => {
    let live = true;
    // Started from a resolved promise so no state is set while the effect itself runs.
    void Promise.resolve()
      .then(() => Promise.all([readChecklist(), engine.refresh(), ensureReport(loaders)]))
      .then(([checklistRead, listed, ensured]) => {
        if (!live) return;
        setMode(modeOf(ensured.progress));
        if (!checklistRead || !listed) setLoadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [engine, loaders, readChecklist, attempt]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  async function answerStage(billStage: string) {
    setMessage(undefined);
    // The choice shows at once; the files wait for the server's answer (BR4.1).
    setStagePicked(billStage);
    try {
      await api("PUT", "/api/case/bill-stage", { body: { billStage } });
    } catch (error) {
      setStagePicked(undefined);
      if (codeOf(error) === "GATE_NOT_PASSED") return gateClosed();
      return setMessage(t(errorTextKey(codeOf(error))));
    }
    await readChecklist();
  }

  function addFiles(files: File[], camera: boolean) {
    setMessage(undefined);
    // A camera run keeps one grouping key; every picker choice gets a new one (BR4.3).
    const key = engine.add(files, camera && cameraKey ? { groupingKey: cameraKey } : {});
    setCameraKey(camera ? key : undefined);
  }

  /** A prompt or row call, then the checklist and the list again (W8 step 1). */
  async function act(method: "POST" | "PUT", path: string, body?: unknown) {
    setMessage(undefined);
    try {
      await api(method, path, body === undefined ? {} : { body });
    } catch (error) {
      return setMessage(t(errorTextKey(codeOf(error))));
    }
    await Promise.all([engine.refresh(), readChecklist()]);
  }

  async function removeRow(localKey: string) {
    const failed = await engine.remove(localKey);
    if (failed) return setMessage(t(errorTextKey(failed)));
    await readChecklist();
  }

  const rowActions: FileRowActions = {
    retry: (localKey) => engine.retry(localKey),
    remove: (localKey) => void removeRow(localKey),
    unlock: (localKey, password) => engine.unlock(localKey, password),
    setType: (fileId, documentType, allPhotos) =>
      void act("PUT", `/api/uploads/${encodeURIComponent(fileId)}/type`, {
        documentType,
        scope: allPhotos ? "document" : "file",
      }),
  };

  const promptActions: PromptActions = {
    keep: (fileId) => void act("POST", `/api/uploads/${encodeURIComponent(fileId)}/keep`),
    removeFile: (fileId) => {
      const row = rows.find((r) => r.fileId === fileId);
      if (row) void removeRow(row.localKey);
    },
    skipPage: (pageId) => void act("POST", `/api/pages/${encodeURIComponent(pageId)}/skip`),
    retake: (pageId, file) => void engine.add([file], { replacesPageId: pageId }),
    addPage: () =>
      (
        document.querySelector('[data-testid="upload-file-input"]') as HTMLInputElement | null
      )?.click(),
  };

  async function checkMyBill() {
    const blocker = checkBlocker(rows);
    if (blocker) return setMessage(blocker);
    setMessage(undefined);
    try {
      await api("POST", "/api/processing");
    } catch (error) {
      const code = codeOf(error);
      if (code === "VALIDATION_FAILED") return setMessage(t("family.upload.no-page"));
      if (code === "GATE_NOT_PASSED") return gateClosed();
      if (code !== "JOB_RUNNING") return setMessage(t(errorTextKey(code)));
    }
    // A new job: the estimate starts when this tab first sees it queued or running (BR5.2).
    dispatch({ type: "estimate-start" });
    familyGo(router, "/progress");
  }

  const stage = checklist?.billStage;
  const shownStage = stagePicked ?? stage;
  const unfinished = rows.some((r) => r.status.kind === "unfinished");
  return (
    <section aria-labelledby="upload-heading">
      <h1 id="upload-heading" className="text-2xl font-semibold">
        {t("family.upload.heading")}
      </h1>
      {loadFailed ? (
        <AlertBox
          tone="error"
          text={t("family.common.load-failed")}
          testId="upload-load-failed"
          action={{
            label: t("family.common.try-again"),
            testId: "upload-try-again",
            onClick: () => {
              setLoadFailed(false);
              setAttempt((n) => n + 1);
            },
          }}
        />
      ) : null}
      <StayQuestion value={shownStage} onChange={(value) => void answerStage(value)} />
      <AddButtons
        enabled={stage !== undefined}
        tipsHidden={state.cameraTipsHidden}
        cameraRun={cameraKey !== undefined}
        onFiles={addFiles}
        onHideTips={() => dispatch({ type: "camera-tips-hidden" })}
        onBlocked={focusStay}
      />
      {unfinished ? (
        <p className="mt-4" data-testid="upload-unfinished-notice">
          {t("family.upload.unfinished-notice")}
        </p>
      ) : null}
      {state.otherCheckFile ? (
        // R-12 (Step 45): files of another check were taken off this page.
        <AlertBox
          tone="info"
          text={t("family.upload.other-check-file")}
          testId="upload-other-check-file"
        />
      ) : null}
      <section aria-labelledby="upload-files-heading" className="mt-6">
        <h2 id="upload-files-heading" className="text-lg font-semibold">
          {t("family.upload.files-heading")}
        </h2>
        {rows.length === 0 ? (
          <p className="mt-2 text-sm" data-testid="upload-empty">
            {t("family.upload.empty")}
          </p>
        ) : (
          <ul className="mt-2 space-y-2" data-testid="upload-list">
            {rows.map((row) => (
              <FileRow key={row.localKey} row={row} online={online} actions={rowActions} />
            ))}
          </ul>
        )}
      </section>
      {checklist ? (
        <PagePrompts
          prompts={checklist.pagePrompts}
          rows={rows}
          actions={promptActions}
          hasReport={mode === "adding"}
        />
      ) : null}
      {checklist ? <DocChecklist checklist={checklist} /> : null}
      {betaCodes.length > 0 ? (
        <div className="card mt-4" data-testid="upload-beta-codes">
          <p>{t("family.upload.beta-codes")}</p>
          <ul className="mt-2 font-mono">
            {betaCodes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="mt-6 text-sm" data-testid="upload-deleted-note">
        {t("family.upload.deleted-note")}
      </p>
      {message ? (
        <p role="alert" className="alert-error mt-4" data-testid="upload-message">
          {message}
        </p>
      ) : null}
      <StatusRegion text={announcement} testId="upload-announce" />
      <div
        className="sticky bottom-0 -mx-4 mt-6 border-t border-border-input/30 bg-background px-4 py-3"
        data-testid="upload-action-bar"
      >
        <div className="flex flex-col gap-2">
          {mode === "adding" ? (
            <FamilyLink
              href="/report"
              className="btn btn-primary"
              data-testid="upload-back-to-report"
            >
              {t("family.upload.back-to-report")}
            </FamilyLink>
          ) : mode === "running" ? (
            <>
              <p data-testid="upload-being-checked">{t("family.upload.being-checked")}</p>
              <FamilyLink
                href="/progress"
                className="btn btn-primary"
                data-testid="upload-see-progress"
              >
                {t("family.upload.see-progress")}
              </FamilyLink>
            </>
          ) : (
            <Button
              className="min-h-12 w-full"
              onClick={() => void checkMyBill()}
              data-testid="upload-start-check"
            >
              {t("family.upload.check-bill")}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
