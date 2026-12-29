"use client";
// M2 Consent and whose bill, the declined view and the beta step (W2, W3; US1.4 to US1.7; BR1.3,
// BR1.6, BR1.9, BR9.2; S2, S3; frontend-components M2). Reached only from M1 in this tab: without
// the notice flag the address is replaced with `/`. "Continue" is never disabled: each missing
// item shows its text under it and focus moves to the first. The answers are cleared in the
// handler once both calls answered 204, so a page Next.js keeps hidden never shows them again.
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { t, type TextKey } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { errorTextKey, isFamilyError } from "@/units/family-ui/api/errors";
import { isChecklist } from "@/units/family-ui/api/guards";
import { FamilyLink } from "@/units/family-ui/journey/FamilyLink";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { CheckField } from "@/units/family-ui/parts/CheckField";
import { ChoiceGroup } from "@/units/family-ui/parts/ChoiceGroup";
import {
  ADULT_DECLARATIONS,
  adultLabel,
  asksAge,
  betaBody,
  consentBody,
  declarationBody,
  EMPTY_FORM,
  firstProblem,
  formProblems,
  RELATIONSHIPS,
  relationshipLabel,
  type ConsentForm,
  type FormField,
} from "./consentForm";

/** The element each field's focus goes to (BR10.3). */
const FOCUS_ID: Readonly<Record<FormField, string>> = {
  relationship: `consent-whose-${RELATIONSHIPS[0]}`,
  minor: "consent-minor-yes",
  guardian: "consent-guardian",
  adult: `consent-adult-${ADULT_DECLARATIONS[0]}`,
  authorised: "consent-authorised",
};

type View = "form" | "declined" | "beta" | "left";

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/** M2. */
export function ConsentScreen() {
  const router = useRouter();
  const { state, dispatch } = useJourney();
  const [form, setForm] = useState<ConsentForm>(EMPTY_FORM);
  const [problems, setProblems] = useState<Partial<Record<FormField, TextKey>>>({});
  const [view, setView] = useState<View>("form");
  const [message, setMessage] = useState<TextKey | undefined>();
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  useScreenMarks(state.noticeSeen);

  // BR1.9: only from M1 in this tab; the server's consent gate stays the judge.
  useEffect(() => {
    if (!state.noticeSeen) familyGo(router, "/", { replace: true });
  }, [state.noticeSeen, router]);

  if (!state.noticeSeen) return null;

  const update = (patch: Partial<ConsentForm>) => setForm((f) => ({ ...f, ...patch }));

  function failWith(error: unknown) {
    const code = codeOf(error);
    if (code === "ANSWERS_LOCKED") return setLocked(true);
    setMessage(errorTextKey(code));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setMessage(undefined);
    setLocked(false);
    const found = formProblems(form);
    setProblems(found);
    const first = firstProblem(found);
    if (first) {
      document.getElementById(FOCUS_ID[first])?.focus();
      return;
    }
    setBusy(true);
    try {
      await api("POST", "/api/consent", { body: consentBody(form.agree) });
      if (!form.agree) {
        // The decline is recorded (AC1.4.3); nothing else is sent.
        setBusy(false);
        return setView("declined");
      }
      await api("POST", "/api/declaration", { body: declarationBody(form) });
    } catch (error) {
      setBusy(false);
      return failWith(error);
    }
    // Both answered 204: clear the answers here, then find out whether a gate is still closed.
    setForm(EMPTY_FORM);
    setProblems({});
    dispatch({ type: "consent-answered" });
    dispatch({ type: "declaration-answered" });
    try {
      await api("GET", "/api/checklist", { guard: isChecklist });
    } catch (error) {
      setBusy(false);
      // A gate still closed right after both answers means the beta answer is outstanding (W3).
      if (codeOf(error) === "GATE_NOT_PASSED") return setView("beta");
      return failWith(error);
    }
    setBusy(false);
    familyGo(router, "/upload");
  }

  async function answerBeta(agree: boolean) {
    setBusy(true);
    setMessage(undefined);
    try {
      await api("POST", "/api/beta-consent", { body: betaBody(agree) });
    } catch (error) {
      setBusy(false);
      if (codeOf(error) === "VALIDATION_FAILED") {
        setMessage("family.common.something-wrong");
        return setView("form");
      }
      return failWith(error);
    }
    setBusy(false);
    dispatch({ type: "beta-agreed", agreed: agree });
    familyGo(router, "/upload");
  }

  async function leave() {
    setBusy(true);
    try {
      await api("DELETE", "/api/session", { quiet401: true });
    } catch {
      // Leaving shows the same text either way: nothing was uploaded.
    }
    setBusy(false);
    setView("left");
  }

  const errorOf = (field: FormField) => (problems[field] ? t(problems[field]) : undefined);
  const firstError = firstProblem(problems);

  if (view === "left") {
    return (
      <section aria-labelledby="consent-left-heading" data-testid="consent-left">
        <h1 id="consent-left-heading" className="text-2xl font-semibold">
          {t("family.start.left")}
        </h1>
      </section>
    );
  }

  if (view === "declined") {
    return (
      <section aria-labelledby="consent-declined-heading" data-testid="consent-declined">
        <h1 id="consent-declined-heading" className="text-2xl font-semibold">
          {t("family.consent.declined")}
        </h1>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Button onClick={() => setView("form")} data-testid="consent-go-back">
            {t("family.consent.go-back")}
          </Button>
          <Button variant="link" onClick={leave} disabled={busy} data-testid="consent-leave">
            {t("family.consent.leave")}
          </Button>
        </div>
      </section>
    );
  }

  if (view === "beta") {
    return (
      <section aria-labelledby="consent-beta-heading" data-testid="consent-beta">
        <h1 id="consent-beta-heading" className="text-2xl font-semibold">
          {t("family.consent.beta-heading")}
        </h1>
        <p className="mt-3">{t("family.consent.beta-body")}</p>
        {message ? <AlertBox tone="error" text={t(message)} testId="consent-error" /> : null}
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Button
            variant="secondary"
            onClick={() => answerBeta(true)}
            disabled={busy}
            data-testid="consent-beta-agree"
          >
            {t("family.consent.beta-agree")}
          </Button>
          <Button
            variant="secondary"
            onClick={() => answerBeta(false)}
            disabled={busy}
            data-testid="consent-beta-decline"
          >
            {t("family.consent.beta-decline")}
          </Button>
        </div>
      </section>
    );
  }

  const relationship = form.relationship;
  return (
    <form onSubmit={submit} noValidate aria-labelledby="consent-heading" data-testid="consent-form">
      <h1 id="consent-heading" className="text-2xl font-semibold">
        {t("family.consent.heading")}
      </h1>
      <p role="alert" className="sr-only" data-testid="consent-announce">
        {firstError ? t(problems[firstError]!) : ""}
      </p>
      <ChoiceGroup
        name="consent-whose"
        legend={t("family.consent.whose-bill")}
        options={RELATIONSHIPS.map((value) => ({
          value,
          label: t(relationshipLabel(value)),
          testId: `consent-whose-${value}`,
        }))}
        value={relationship}
        error={errorOf("relationship")}
        onChange={(value) => update({ relationship: value as ConsentForm["relationship"] })}
      />
      {asksAge(form) ? (
        <ChoiceGroup
          name="consent-minor"
          legend={t("family.consent.under-18")}
          options={[
            { value: "yes", label: t("family.consent.under-18.yes"), testId: "consent-minor-yes" },
            { value: "no", label: t("family.consent.under-18.no"), testId: "consent-minor-no" },
          ]}
          value={form.minor}
          error={errorOf("minor")}
          onChange={(value) => update({ minor: value as "yes" | "no" })}
        />
      ) : null}
      {asksAge(form) && form.minor === "yes" ? (
        <CheckField
          id="consent-guardian"
          label={t("start.guardian-declared")}
          checked={form.guardian}
          error={errorOf("guardian")}
          onChange={(guardian) => update({ guardian })}
          testId="consent-guardian"
        />
      ) : null}
      {asksAge(form) && form.minor === "no" && relationship ? (
        <>
          <ChoiceGroup
            name="consent-adult"
            legend={t("family.consent.adult-heading")}
            options={ADULT_DECLARATIONS.map((value) => ({
              value,
              label: t(adultLabel(value, relationship)),
              testId: `consent-adult-${value}`,
            }))}
            value={form.adult}
            error={errorOf("adult")}
            onChange={(value) => update({ adult: value as ConsentForm["adult"] })}
          />
          {form.adult === "patient-has-passed-away" ? (
            <p className="mt-2" data-testid="consent-sorry">
              {t("family.consent.sorry")}
            </p>
          ) : null}
        </>
      ) : null}
      <CheckField
        id="consent-authorised"
        label={t("family.consent.authorised")}
        checked={form.authorised}
        error={errorOf("authorised")}
        onChange={(authorised) => update({ authorised })}
        testId="consent-authorised"
      />
      <CheckField
        id="consent-agree"
        label={t("family.consent.agree")}
        checked={form.agree}
        onChange={(agree) => update({ agree })}
        testId="consent-agree"
      />
      {locked ? (
        <div role="alert" className="alert-error mt-4" data-testid="consent-locked">
          <p>{t("error.answers-locked")}</p>
          <FamilyLink
            href="/upload"
            className="text-primary underline"
            data-testid="consent-locked-link"
          >
            {t("family.consent.answers-locked-link")}
          </FamilyLink>
        </div>
      ) : null}
      {message ? <AlertBox tone="error" text={t(message)} testId="consent-error" /> : null}
      <Button
        type="submit"
        className="mt-6 min-h-12 w-full sm:w-auto"
        data-testid="consent-continue"
      >
        {t("family.common.continue")}
      </Button>
    </form>
  );
}
