"use client";
// M7 Finding detail (W18; BR7.7, BR7.10; OQ-FU5): the finding as given, with "Will ask" / "Not
// pursuing" (`PUT /findings/{findingId}/mark`, then `GET /report` so the Top 3, checklist and desk
// summary follow) and "Was this helpful?" (`PUT …/rating` with that rating's fixed reasons;
// "Clear my answer" is `DELETE …/rating`). A failed call puts the control back as it was and shows
// the catalogue text. Ratings are shown from tab memory, keyed by finding ID (W17 step 5). "See the
// bill line" is not offered: no file stays on the device (OQ-FU5). The screen opens and closes it.
import { forwardRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/contracts/types/shapes";
import { FAMILY_VOCAB, t, tf, type TextKey } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { errorTextKey, isFamilyError } from "@/units/family-ui/api/errors";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { loadReport } from "@/units/family-ui/journey/loadReport";
import type { RatingMemo } from "@/units/family-ui/journey/store";
import { ChoiceGroup } from "@/units/family-ui/parts/ChoiceGroup";
import { ClassLabel } from "@/units/family-ui/parts/ClassLabel";
import { SelectField } from "@/units/family-ui/parts/SelectField";
import { ParagraphText } from "@/units/family-ui/report/ParagraphText";
import type { ReportFinding } from "@/units/family-ui/report/changeNotice";
import { confidenceText } from "@/units/family-ui/screens/report/ReportParts";

/** The three ratings, in screen order. */
export const RATINGS = ["helpful", "not-helpful", "wrong"] as const;
type Rating = (typeof RATINGS)[number];
type Mark = "will-ask" | "not-pursuing";

/** The fixed reasons of a rating (none for Helpful). */
export function reasonsOf(rating: Rating): readonly string[] {
  return rating === "helpful" ? [] : FAMILY_VOCAB.ratingReasons[rating];
}

/** The catalogue text for a failed mark or rating: the 429 text, else "That wasn't saved". */
export function failureText(error: unknown): string {
  const code = isFamilyError(error) ? error.code : "INTERNAL";
  return code === "RATE_LIMITED" ? t(errorTextKey(code)) : t("family.finding.save-failed");
}

function path(finding: ReportFinding, end: "mark" | "rating"): string {
  return `/api/findings/${encodeURIComponent(finding.findingId)}/${end}`;
}

/** The props of the panel. */
export interface FindingPanelProps {
  readonly finding: ReportFinding;
  readonly versions: ReportContent["versions"];
  /** `h1` in the phone's full view, `h2` in the desktop panel. */
  readonly headingLevel: "h1" | "h2";
  readonly onClose: () => void;
}

/** The finding panel. The forwarded ref is its heading, which takes focus on open (BR7.10). */
export const FindingPanel = forwardRef<HTMLHeadingElement, FindingPanelProps>(function FindingPanel(
  { finding, versions, headingLevel, onClose },
  headingRef,
) {
  const { state, dispatch, loaders } = useJourney();
  // The family's choice while its call is out, kept only for the finding and the report mark it
  // was made on: a new finding, or the report read again after a mark, shows its own mark.
  const [choice, setChoice] = useState<{ id: string; base?: Mark; value: Mark } | undefined>();
  const [markError, setMarkError] = useState<{ id: string; text: string } | undefined>();
  const [ratingError, setRatingError] = useState<{ id: string; text: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const rating = state.ratings[finding.findingId];
  const Heading = headingLevel;
  const mark =
    choice && choice.id === finding.findingId && choice.base === finding.mark
      ? choice.value
      : finding.mark;

  async function chooseMark(next: Mark) {
    if (busy || next === mark) return;
    setChoice({
      id: finding.findingId,
      ...(finding.mark ? { base: finding.mark } : {}),
      value: next,
    });
    setMarkError(undefined);
    setBusy(true);
    try {
      await api("PUT", path(finding, "mark"), { body: { mark: next } });
    } catch (error) {
      setChoice(undefined);
      setMarkError({ id: finding.findingId, text: failureText(error) });
      setBusy(false);
      return;
    }
    setBusy(false);
    // The Top 3, the checklist and the desk summary follow the mark (W18 step 3).
    await loadReport(loaders).catch(() => undefined);
  }

  async function rate(next: RatingMemo | undefined) {
    if (busy) return;
    const before = rating;
    dispatch({ type: "rating", findingId: finding.findingId, ...(next ? { memo: next } : {}) });
    setRatingError(undefined);
    setBusy(true);
    try {
      if (next) {
        const body = next.reason
          ? { rating: next.rating, fixedReason: next.reason }
          : { rating: next.rating };
        await api("PUT", path(finding, "rating"), { body });
      } else {
        await api("DELETE", path(finding, "rating"));
      }
    } catch (error) {
      dispatch({
        type: "rating",
        findingId: finding.findingId,
        ...(before ? { memo: before } : {}),
      });
      setRatingError({ id: finding.findingId, text: failureText(error) });
    } finally {
      setBusy(false);
    }
  }

  const reasons = rating ? reasonsOf(rating.rating) : [];
  return (
    <article aria-labelledby="finding-heading" className="card" data-testid="finding-panel">
      <Heading
        id="finding-heading"
        ref={headingRef}
        tabIndex={-1}
        className={`${headingLevel === "h1" ? "text-2xl" : "text-xl"} font-semibold`}
        data-testid="finding-heading"
      >
        {finding.plainName}
      </Heading>
      <p className="mt-2 flex flex-wrap items-center gap-2">
        <ClassLabel classText={finding.classText} testId="finding-class" />
        <span data-testid="finding-confidence">{confidenceText(finding)}</span>
      </p>
      <Section heading="family.finding.who-to-ask">
        <p data-testid="finding-who">{finding.routeText}</p>
      </Section>
      <Section heading="family.finding.what-it-is">
        <ParagraphText paragraph={finding.explanation} />
      </Section>
      <Section heading="family.finding.what-we-noticed">
        <ParagraphText paragraph={finding.observation} />
        <ul className="mt-2 space-y-2" data-testid="finding-evidence">
          {finding.evidence.map((e, i) => (
            <li key={i} className="break-words">
              <p className="text-sm text-muted-foreground">{e.locationText}</p>
              {e.textAsRead ? <p>{e.textAsRead}</p> : null}
              {e.amountText ? <p className="tabular-nums">{e.amountText}</p> : null}
              <p className="text-sm">
                {`${t("family.finding.rule")}: `}
                {e.referenceText}
              </p>
            </li>
          ))}
        </ul>
      </Section>
      <Section heading="family.finding.why-wrong">
        <ParagraphText paragraph={finding.potentialConcern} />
        <p className="mt-1 tabular-nums" data-testid="finding-amount">
          {tf("family.finding.amount", { amount: finding.amountText })}
        </p>
      </Section>
      <Section heading="family.finding.what-to-do">
        <ul className="space-y-3" data-testid="finding-actions">
          {finding.followUpActions.map((action, i) => (
            <li key={i}>
              <ParagraphText paragraph={action.ask} />
              <p className="text-sm">{action.whomText}</p>
              {action.attachText ? (
                <p className="text-sm">
                  {`${t("family.finding.what-to-attach")}: `}
                  {action.attachText}
                </p>
              ) : null}
              {action.byWhenText ? (
                <p className="text-sm">
                  {`${t("family.finding.by-when")}: `}
                  {action.byWhenText}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>
      <ChoiceGroup
        name="finding-mark"
        legend={t("family.finding.mark-question")}
        options={(["will-ask", "not-pursuing"] as const).map((m) => ({
          value: m,
          label: t(`family.finding.mark.${m}`),
          testId: `finding-mark-${m}`,
        }))}
        value={mark}
        error={markError?.id === finding.findingId ? markError.text : undefined}
        onChange={(value) => void chooseMark(value as Mark)}
        testId="finding-mark"
      />
      <ChoiceGroup
        name="finding-rating"
        legend={t("family.finding.rating-question")}
        options={RATINGS.map((r) => ({
          value: r,
          label: t(`family.finding.rating.${r}`),
          testId: `finding-rating-${r}`,
        }))}
        value={rating?.rating}
        error={ratingError?.id === finding.findingId ? ratingError.text : undefined}
        onChange={(value) => void rate({ rating: value as Rating })}
        testId="finding-rating"
      />
      {rating && reasons.length > 0 ? (
        <SelectField
          id="finding-reason"
          label={t("family.finding.reason")}
          options={reasons.map((code) => ({
            value: code,
            label: t(`family.vocab.rating-reason.${code}` as TextKey),
          }))}
          value={rating.reason}
          onChange={(reason) => void rate({ rating: rating.rating, ...(reason ? { reason } : {}) })}
          testId="finding-reason"
        />
      ) : null}
      {rating ? (
        <Button
          variant="link"
          className="mt-2"
          onClick={() => void rate(undefined)}
          data-testid="finding-rating-clear"
        >
          {t("family.finding.rating-clear")}
        </Button>
      ) : null}
      <p className="mt-4 text-sm text-muted-foreground" data-testid="finding-details">
        {`${t("family.finding.details")}: ${finding.checkIdText} · ${versions.ruleLibraryVersion} · ${versions.contentVersion}`}
      </p>
      <Button variant="secondary" className="mt-4" onClick={onClose} data-testid="finding-back">
        {t("family.finding.back")}
      </Button>
    </article>
  );
});

function Section({
  heading,
  children,
}: {
  readonly heading: TextKey;
  readonly children: ReactNode;
}) {
  return (
    <section className="mt-4">
      <h3 className="font-semibold">{t(heading)}</h3>
      <div className="mt-1">{children}</div>
    </section>
  );
}
