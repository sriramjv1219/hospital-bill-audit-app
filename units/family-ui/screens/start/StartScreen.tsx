"use client";
// M1 Start and the ending views (W1; US1.2; BR1.4, BR1.7, BR1.8, BR1.10; S35, S36; frontend-
// components M1). With an ending flag it draws that view, sends nothing on load and replaces the
// address with `/`. Without one it reads the session status (and, when live, the progress and the
// file list) to choose between "Start my check" and "Continue your check"; it never starts a
// session on mount. Showing M1 sets the notice flag, the only way to reach `/consent` (BR1.9).
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { t, type TextKey } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isStartedResponse } from "@/units/family-ui/api/guards";
import type { EndView } from "@/units/family-ui/journey/endTab";
import { familyGo, type FamilyAddress } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { ConfirmDialog } from "@/units/family-ui/parts/ConfirmDialog";
import { ShowMore } from "@/units/family-ui/parts/ShowMore";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { probeSession, type StartProbe } from "./startProbe";

const TICKS: readonly TextKey[] = [
  "family.start.tick.free",
  "family.start.tick.deleted",
  "family.start.tick.time",
];
const STRIP: readonly TextKey[] = [
  "family.start.strip.upload",
  "family.start.strip.confirm",
  "family.start.strip.report",
];
const NOT: readonly TextKey[] = [
  "family.start.not.advice",
  "family.start.not.outcome",
  "family.start.not.insurance",
  "family.start.not.you-decide",
];
const PRIVACY_MORE: readonly TextKey[] = [
  "family.start.privacy.how-long",
  "family.start.privacy.who",
  "family.start.privacy.rights",
];

/** The text of each ending view (W22 step 4, W24, W25). */
const END_TEXT: Readonly<Record<EndView, TextKey>> = {
  ended: "family.start.ended",
  discarded: "family.start.discarded",
  "discarded-deleting": "family.start.discarded-deleting",
  done: "family.start.done",
  "done-deleting": "family.start.done-deleting",
};

/** The views that offer "Start a new check" (BR1.7): the ended and the Done views. */
const OFFERS_NEW_CHECK: ReadonlySet<EndView> = new Set(["ended", "done", "done-deleting"]);

/** The props of M1: the ending view the address flag named, read by the page. */
export interface StartScreenProps {
  readonly end?: EndView;
}

/** An ending view (BR1.10): fixed text, and "Start a new check" on the ended and Done views. */
function EndingView({ view }: { readonly view: EndView }) {
  const { end, endByFamily } = useJourney();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // "Start a new check" (BR1.7; S25, S35): a full document load to `/`, asking first only when
  // this browser holds another check with real progress.
  async function startNewCheck() {
    setBusy(true);
    setFailed(false);
    const found = await probeSession();
    setBusy(false);
    if (found.kind === "error") return setFailed(true);
    if (found.kind === "live") return setAsking(true);
    end(undefined);
  }

  async function replace() {
    setBusy(true);
    try {
      await api("POST", "/api/session", {
        body: { replaceExisting: true },
        guard: isStartedResponse,
        quiet401: true,
      });
    } catch {
      setBusy(false);
      setAsking(false);
      return setFailed(true);
    }
    // The other check was deleted by the family's own action: the other tabs are told (BR2.10).
    endByFamily(undefined);
  }

  return (
    <section aria-labelledby="start-ending-heading" data-testid={`start-${view}`}>
      <h1
        id="start-ending-heading"
        className="text-2xl font-semibold"
        data-testid="start-ending-text"
      >
        {t(END_TEXT[view])}
      </h1>
      {failed ? (
        <AlertBox tone="error" text={t("family.common.load-failed")} testId="start-error" />
      ) : null}
      {OFFERS_NEW_CHECK.has(view) ? (
        <Button
          className="mt-6"
          onClick={startNewCheck}
          disabled={busy}
          data-testid="start-new-check"
        >
          {t("family.start.new-check")}
        </Button>
      ) : null}
      <ConfirmDialog
        open={asking}
        title={t("family.start.new-check")}
        text={t("family.start.replace-question")}
        confirmLabel={t("family.start.replace-yes")}
        cancelLabel={t("family.common.cancel")}
        destructive
        onConfirm={replace}
        onCancel={() => setAsking(false)}
        testId="start-replace-dialog"
      />
    </section>
  );
}

/** M1, the start screen. */
export function StartScreen({ end: endView }: StartScreenProps) {
  const router = useRouter();
  const { state, dispatch } = useJourney();
  const [probe, setProbe] = useState<StartProbe | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(false);
  const [failed, setFailed] = useState(false);
  useScreenMarks(probe !== undefined || endView !== undefined);

  // An ending view sends nothing and drops the flag from the address, so a reload shows M1.
  useEffect(() => {
    if (endView) window.history.replaceState(null, "", "/");
  }, [endView]);

  useEffect(() => {
    if (endView) return;
    dispatch({ type: "notice-seen" });
    let live = true;
    void probeSession().then((found) => {
      if (!live) return;
      setProbe(found);
      if (found.kind === "empty") dispatch({ type: "session-known", value: "empty" });
      if (found.kind === "live") dispatch({ type: "session-known", value: "live" });
    });
    return () => {
      live = false;
    };
  }, [endView, dispatch, attempt]);

  if (endView) return <EndingView view={endView} />;

  async function startMyCheck() {
    setBusy(true);
    setFailed(false);
    try {
      await api("POST", "/api/session", { body: {}, guard: isStartedResponse, quiet401: true });
    } catch {
      setBusy(false);
      return setFailed(true);
    }
    setBusy(false);
    if (state.sessionKnown === "none") dispatch({ type: "session-known", value: "empty" });
    familyGo(router, "/consent");
  }

  async function leave() {
    if (probe?.kind === "empty") {
      setBusy(true);
      try {
        await api("DELETE", "/api/session", { quiet401: true });
      } catch (error) {
        setBusy(false);
        if (!(isFamilyError(error) && error.code === "SESSION_INVALID")) return setFailed(true);
      }
      setBusy(false);
    }
    setLeft(true);
  }

  if (left) {
    return (
      <section aria-labelledby="start-left-heading" data-testid="start-left">
        <h1 id="start-left-heading" className="text-2xl font-semibold">
          {t("family.start.left")}
        </h1>
      </section>
    );
  }

  const route: FamilyAddress | undefined = probe?.kind === "live" ? probe.route : undefined;
  return (
    <section aria-labelledby="start-heading">
      <h1 id="start-heading" className="text-3xl font-semibold" data-testid="start-heading">
        {t("family.start.heading")}
      </h1>
      <p className="mt-3">{t("family.start.lead")}</p>
      <ul className="mt-4 list-disc space-y-1 pl-5" data-testid="start-ticks">
        {TICKS.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ul>
      <ol className="mt-6 hidden gap-4 lg:flex" data-testid="start-strip">
        {STRIP.map((key, i) => (
          <li key={key} className="card flex-1">
            <span className="font-semibold">{i + 1}. </span>
            {t(key)}
          </li>
        ))}
      </ol>
      <section aria-labelledby="start-not-heading" className="mt-6">
        <h2 id="start-not-heading" className="text-xl font-semibold">
          {t("family.start.not-heading")}
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5" data-testid="start-not">
          {NOT.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="start-privacy-heading" className="mt-6">
        <h2 id="start-privacy-heading" className="text-xl font-semibold">
          {t("family.start.privacy-heading")}
        </h2>
        <p className="mt-2">{t("family.start.privacy.what")}</p>
        <p className="mt-1">{t("family.start.privacy.why")}</p>
        <ShowMore testId="start-more-detail">
          <ul className="list-disc space-y-1 pl-5">
            {PRIVACY_MORE.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </ShowMore>
      </section>

      {probe?.kind === "error" || failed ? (
        <AlertBox
          tone="error"
          text={t("family.common.load-failed")}
          testId="start-error"
          action={{
            label: t("family.common.try-again"),
            testId: "start-try-again",
            onClick: () => {
              setFailed(false);
              setProbe(undefined);
              setAttempt((n) => n + 1);
            },
          }}
        />
      ) : null}
      <StatusRegion text={probe === undefined ? t("family.common.loading") : ""} />

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        {route ? (
          <Button
            onClick={() => familyGo(router, route)}
            className="min-h-12"
            data-testid="start-continue"
          >
            {t("family.start.continue")}
          </Button>
        ) : (
          <>
            <Button
              onClick={startMyCheck}
              disabled={probe === undefined || probe.kind === "error" || busy}
              className="min-h-12"
              data-testid="start-start"
            >
              {t("family.start.start")}
            </Button>
            <Button
              variant="link"
              onClick={leave}
              disabled={probe === undefined || busy}
              data-testid="start-leave"
            >
              {t("family.start.leave")}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
