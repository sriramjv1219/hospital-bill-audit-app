"use client";
// One letter on M9 (W21 steps 2 to 4; BR8.1 to BR8.3; S26): a disclosure titled by the offer.
// Opening it reads `GET /letters/{letterType}` once (the audience comes from the session on the
// server). The body goes into a labelled text area with the disclaimer below it, outside the
// area. Edits stay in tab memory and are never sent. After a 500 ms pause in typing the device's
// own `checkWording` shows a gentle note per problem, and never blocks Copy. "Copy" puts the
// edited body and the disclaimer on the clipboard and announces "Letter copied". "Download" builds
// a one-letter PDF on the device with the family's edits (code generation Step 41), named
// `letter-YYYY-MM-DD.pdf`; it only downloads, and nothing is sent.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { GeneratedLetter } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isGeneratedLetter } from "@/units/family-ui/api/guards";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { ShowMore } from "@/units/family-ui/parts/ShowMore";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { useWide } from "@/units/family-ui/parts/useWide";
import { useSaveFlow, type LoadPdf } from "@/units/family-ui/pdf/SaveFlow";

/** The pause after typing before the wording check runs (BR8.2). */
export const WORDING_PAUSE_MS = 500;
/** The longest text the wording check is run on (BR8.2). */
export const WORDING_MAX = 20_000;

/** The device wording check, loaded with the letters page only (BR11.2). */
export type WordingCheck = (text: string) => {
  readonly problems: readonly { readonly term: string }[];
};

/** The text "Copy" puts on the clipboard: the body as edited, then the disclaimer (BR8.3). */
export function copiedText(body: string, disclaimer: string): string {
  return `${body}\n\n${disclaimer}`;
}

/** The notes the wording check gives for a text (each problem's term once, in order). */
export function wordingNotes(text: string, check: WordingCheck | undefined): string[] {
  if (text.length > WORDING_MAX) return [t("family.letters.too-long")];
  if (!check) return [];
  const terms = [...new Set(check(text).problems.map((p) => p.term))];
  return terms.map((term) => tf("family.letters.wording-note", { term }));
}

/** The props of a letter. */
export interface LetterEditorProps {
  readonly letterType: GeneratedLetter["letterType"];
  readonly title: string;
  readonly check?: WordingCheck;
  /** For tests: the PDF module loader. */
  readonly loadPdf?: LoadPdf;
}

type Opened = "closed" | "loading" | "ready" | "not-ready" | "failed";

/** One letter, generated when opened. */
export function LetterEditor({ letterType, title, check, loadPdf }: LetterEditorProps) {
  const { state, dispatch } = useJourney();
  const wide = useWide();
  const download = useSaveFlow({ allowShare: false, wide, ...(loadPdf ? { loadPdf } : {}) });
  const memo = state.letters[letterType];
  const [opened, setOpened] = useState<Opened>(memo ? "ready" : "closed");
  const [notes, setNotes] = useState<string[]>([]);
  const [copy, setCopy] = useState<{ ok: boolean; text: string } | undefined>();
  const body = memo ? (memo.edited ?? memo.letter.body) : "";
  const areaId = `letters-${letterType}-text`;

  async function open() {
    if (memo || opened === "loading") return;
    setOpened("loading");
    try {
      const { value } = await api("GET", `/api/letters/${encodeURIComponent(letterType)}`, {
        guard: isGeneratedLetter,
      });
      dispatch({ type: "letter", letterType, memo: { letter: value } });
      setOpened("ready");
      // Focus goes to the start of the text (W21 step 2).
      requestAnimationFrame(() => {
        const area = document.getElementById(areaId) as HTMLTextAreaElement | null;
        area?.focus();
        area?.setSelectionRange(0, 0);
      });
    } catch (error) {
      // A 422: the full check has not finished, or the letter is not offered (W21 step 2).
      setOpened(isFamilyError(error) && error.status === 422 ? "not-ready" : "failed");
    }
  }

  // The wording check after a pause in typing; nothing is sent (S26).
  useEffect(() => {
    if (!memo) return;
    const timer = setTimeout(() => setNotes(wordingNotes(body, check)), WORDING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [memo, body, check]);

  async function copyLetter() {
    if (!memo) return;
    try {
      await navigator.clipboard.writeText(copiedText(body, memo.letter.disclaimer));
      setCopy({ ok: true, text: t("family.letters.copied") });
    } catch {
      setCopy({ ok: false, text: t("family.letters.copy-failed") });
    }
  }

  return (
    <li data-testid={`letters-letter-${letterType}`}>
      <ShowMore summary={title} onOpen={() => void open()} testId={`letters-open-${letterType}`}>
        {opened === "loading" ? <p>{t("family.common.loading")}</p> : null}
        {opened === "not-ready" ? (
          <p role="status" data-testid="letters-not-ready">
            {t("family.letters.not-ready")}
          </p>
        ) : null}
        {opened === "failed" ? (
          <div role="alert" className="alert-error" data-testid="letters-failed">
            <p>{t("family.common.something-wrong")}</p>
            <Button
              variant="secondary"
              className="mt-2"
              onClick={() => {
                setOpened("closed");
                void Promise.resolve().then(open);
              }}
              data-testid="letters-try-again"
            >
              {t("family.common.try-again")}
            </Button>
          </div>
        ) : null}
        {memo ? (
          <>
            <label htmlFor={areaId} className="block font-semibold">
              {t("family.letters.editor-label")}
            </label>
            <Textarea
              id={areaId}
              value={body}
              rows={12}
              onChange={(e) =>
                dispatch({
                  type: "letter",
                  letterType,
                  memo: { letter: memo.letter, edited: e.target.value },
                })
              }
              className="mt-1"
              data-testid="letters-text"
            />
            <p className="mt-1 text-sm">{t("family.letters.edits-lost")}</p>
            <ul className="mt-2 space-y-1" data-testid="letters-wording">
              {notes.map((note) => (
                <li key={note} className="text-sm">
                  {note}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm" data-testid="letters-disclaimer">
              {memo.letter.disclaimer}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => void copyLetter()}
                data-testid="letters-copy"
              >
                {t("family.letters.copy")}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  if (download.phase.kind === "building") return;
                  void download.start({
                    kind: "letter",
                    letter: memo.letter,
                    ...(memo.edited !== undefined ? { edited: memo.edited } : {}),
                  });
                }}
                aria-disabled={download.phase.kind === "building" ? true : undefined}
                data-testid="letters-download"
              >
                {t("family.letters.download")}
              </Button>
            </div>
            <StatusRegion
              visible={download.phase.kind === "building" && download.phase.preparing}
              text={
                download.phase.kind === "building" && download.phase.preparing
                  ? t("family.pdf.preparing")
                  : ""
              }
              testId="letters-download-preparing"
            />
            {download.phase.kind === "failed" ? (
              <p
                role="alert"
                className="mt-2 font-medium text-destructive"
                data-testid="letters-download-failed"
              >
                {t(
                  download.phase.reason === "load"
                    ? "family.pdf.load-failed"
                    : "family.pdf.build-failed",
                )}
              </p>
            ) : null}
            {copy && !copy.ok ? (
              <p className="mt-2 font-medium text-destructive" data-testid="letters-copy-failed">
                {copy.text}
              </p>
            ) : null}
            <StatusRegion text={copy?.ok ? copy.text : ""} testId="letters-copied" />
          </>
        ) : null}
      </ShowMore>
    </li>
  );
}
