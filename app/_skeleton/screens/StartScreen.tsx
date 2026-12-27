"use client";

// Start screen (journey J1): starts the session, shows the notice with the processing
// consent choice, and takes the relationship and authority declarations (US1.4 to US1.7).
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { t } from "@/text/catalogue";
import { api } from "../api";
import {
  consentBody,
  consentProblems,
  declarationBody,
  declarationProblems,
  needsAdultConsent,
  RELATIONSHIPS,
  type DeclarationAnswers,
  type Relationship,
} from "../forms";
import { ErrorList } from "./ErrorList";

function Check(props: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <input
        id={props.id}
        type="checkbox"
        className="mt-1 h-5 w-5 accent-primary"
        checked={props.checked}
        onChange={(event) => props.onChange(event.target.checked)}
        data-testid={props.id}
      />
      <label htmlFor={props.id}>{props.label}</label>
    </div>
  );
}

const INITIAL: DeclarationAnswers = {
  relationship: "self",
  authorisedToShare: false,
  patientIsMinor: false,
  guardianDeclared: false,
  patientDeceased: false,
  adultConsentOrAuthorityDeclared: false,
};

export function StartScreen() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [noticeShown, setNoticeShown] = useState(false);
  const [processingConsent, setProcessingConsent] = useState(false);
  const [d, setD] = useState<DeclarationAnswers>(INITIAL);
  const update = (patch: Partial<DeclarationAnswers>) => setD((prev) => ({ ...prev, ...patch }));

  useEffect(() => {
    let live = true;
    void api("POST", "/session").then((started) => {
      if (!live) return;
      if (started.ok) setReady(true);
      else setErrors([started.message]);
    });
    return () => {
      live = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems = [
      ...consentProblems({ noticeShown, processingConsent }),
      ...declarationProblems(d),
    ];
    if (problems.length > 0) return setErrors(problems.map(t));
    setBusy(true);
    const consent = await api("POST", "/consent", {
      json: consentBody({ noticeShown, processingConsent }),
    });
    const declared = consent.ok
      ? await api("POST", "/declaration", { json: declarationBody(d) })
      : consent;
    setBusy(false);
    if (!declared.ok) return setErrors([declared.message]);
    router.push("/upload");
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={submit} noValidate data-testid="start-form">
      <h1 className="text-2xl font-semibold">{t("start.heading")}</h1>
      {!ready && errors.length === 0 && <p role="status">{t("start.starting")}</p>}
      <ErrorList messages={errors} testId="start-errors" />
      <fieldset className="card flex flex-col gap-3">
        <legend className="px-1 text-lg font-semibold">{t("start.notice-heading")}</legend>
        <p>{t("start.notice-body")}</p>
        <Check
          id="start-notice-shown"
          label={t("start.notice-shown")}
          checked={noticeShown}
          onChange={setNoticeShown}
        />
        <Check
          id="start-processing-consent"
          label={t("start.processing-consent")}
          checked={processingConsent}
          onChange={setProcessingConsent}
        />
      </fieldset>
      <fieldset className="card flex flex-col gap-3">
        <legend className="px-1 text-lg font-semibold">{t("start.declarations-heading")}</legend>
        <label htmlFor="start-relationship">{t("start.relationship")}</label>
        <select
          id="start-relationship"
          className="field-input"
          value={d.relationship}
          onChange={(event) => update({ relationship: event.target.value as Relationship })}
          data-testid="start-relationship"
        >
          {RELATIONSHIPS.map((value) => (
            <option key={value} value={value}>
              {t(`start.relationship.${value}`)}
            </option>
          ))}
        </select>
        <Check
          id="start-authorised"
          label={t("start.authorised-to-share")}
          checked={d.authorisedToShare}
          onChange={(v) => update({ authorisedToShare: v })}
        />
        <Check
          id="start-minor"
          label={t("start.patient-is-minor")}
          checked={d.patientIsMinor}
          onChange={(v) => update({ patientIsMinor: v })}
        />
        {d.patientIsMinor && (
          <Check
            id="start-guardian"
            label={t("start.guardian-declared")}
            checked={d.guardianDeclared}
            onChange={(v) => update({ guardianDeclared: v })}
          />
        )}
        {d.relationship !== "self" && (
          <Check
            id="start-deceased"
            label={t("start.patient-deceased")}
            checked={d.patientDeceased}
            onChange={(v) => update({ patientDeceased: v })}
          />
        )}
        {needsAdultConsent(d) && (
          <Check
            id="start-adult-consent"
            label={t("start.adult-consent")}
            checked={d.adultConsentOrAuthorityDeclared}
            onChange={(v) => update({ adultConsentOrAuthorityDeclared: v })}
          />
        )}
      </fieldset>
      <button
        type="submit"
        className="btn btn-primary"
        disabled={!ready || busy}
        data-testid="start-continue"
      >
        {t("start.continue")}
      </button>
    </form>
  );
}
