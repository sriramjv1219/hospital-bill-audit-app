"use client";
// The upload screen's other parts (W4, W5, W8; BR4.1, BR4.10, BR4.11; frontend-components M3):
// the stay question, the add buttons with the camera tips, the document checklist and the page
// prompts. Each calls back to the screen, which owns every call.
import { useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import type { Checklist, PagePrompt } from "@/contracts/types/shapes";
import { t, tf, type TextKey } from "@/text/catalogue";
import { BILL_STAGES, DOCUMENT_TYPES } from "@/units/family-ui/api/guards";
import { FamilyLink } from "@/units/family-ui/journey/FamilyLink";
import type { FileRowModel } from "@/units/family-ui/upload/fileStatus";
import { CheckField } from "@/units/family-ui/parts/CheckField";
import { ChoiceGroup } from "@/units/family-ui/parts/ChoiceGroup";
import { SheetPanel } from "@/units/family-ui/parts/SheetPanel";
import { typeLabelKey } from "./FileRow";

/** "When are you checking?" (W4; BR4.1), asked before any file. */
export function StayQuestion({
  value,
  onChange,
}: {
  readonly value?: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div data-testid="upload-stay">
      <ChoiceGroup
        name="upload-stage"
        legend={t("family.upload.stage-question")}
        options={BILL_STAGES.map((stage) => ({
          value: stage,
          label: t(`family.upload.stage.${stage}`),
          testId: `upload-stage-${stage}`,
        }))}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}

/** The props of the add buttons. */
export interface AddButtonsProps {
  readonly enabled: boolean;
  readonly tipsHidden: boolean;
  readonly cameraRun: boolean;
  readonly onFiles: (files: File[], camera: boolean) => void;
  readonly onHideTips: () => void;
  readonly onBlocked: () => void;
}

/**
 * "Take a photo" (phone only) with the camera tips, "Choose files", the desktop drop area and the
 * WhatsApp line (W5; AC2.2.1 to AC2.2.3). Until the stay question is answered both buttons are
 * marked unavailable and a press announces why (BR4.1).
 */
export function AddButtons(props: AddButtonsProps) {
  const { enabled, tipsHidden, cameraRun, onFiles, onHideTips, onBlocked } = props;
  const chooser = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [tipsOpen, setTipsOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  // The tips close when Next.js hides the page (BR2.9).
  useLayoutEffect(() => () => setTipsOpen(false), []);

  const picked = (cameraInput: boolean) => (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    // A cancelled or failed camera adds nothing and loses nothing (AC2.2.3).
    if (files.length > 0) onFiles(files, cameraInput);
  };

  const openCamera = () => {
    setTipsOpen(false);
    camera.current?.click();
  };

  return (
    <div className="mt-6" data-testid="upload-add">
      <div className="flex flex-col gap-3 sm:flex-row">
        <Button
          className="min-h-12 lg:hidden"
          aria-disabled={!enabled || undefined}
          onClick={() => {
            if (!enabled) return onBlocked();
            if (tipsHidden) openCamera();
            else setTipsOpen(true);
          }}
          data-testid="upload-take-photo"
        >
          {t(cameraRun ? "family.upload.next-page" : "family.upload.take-photo")}
        </Button>
        <Button
          variant="secondary"
          className="min-h-12"
          aria-disabled={!enabled || undefined}
          onClick={() => (enabled ? chooser.current?.click() : onBlocked())}
          data-testid="upload-choose-files"
        >
          {t("family.upload.choose-files")}
        </Button>
      </div>
      {!enabled ? (
        <p className="mt-2 text-sm" data-testid="upload-stage-first">
          {t("family.upload.stage-first")}
        </p>
      ) : null}
      <div
        className={`mt-4 hidden min-h-24 items-center justify-center rounded-lg border-2 border-dashed p-4 lg:flex ${dropping ? "border-primary" : "border-border-input"}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDropping(false);
          const files = Array.from(e.dataTransfer.files);
          if (!enabled) return onBlocked();
          if (files.length > 0) onFiles(files, false);
        }}
        data-testid="upload-drop-area"
      >
        <span>{t("family.upload.drop-area")}</span>
      </div>
      <p className="mt-2 text-sm">{t("family.upload.whatsapp")}</p>
      <input
        ref={chooser}
        type="file"
        multiple
        accept="application/pdf,image/*"
        hidden
        onChange={picked(false)}
        data-testid="upload-file-input"
      />
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={picked(true)}
        data-testid="upload-camera-input"
      />
      <SheetPanel
        title={t("family.upload.tips-heading")}
        open={tipsOpen}
        onClose={() => setTipsOpen(false)}
        testId="upload-camera-tips"
      >
        <ul className="list-disc space-y-1 pl-5">
          <li>{t("family.upload.tip.flat")}</li>
          <li>{t("family.upload.tip.glare")}</li>
          <li>{t("family.upload.tip.edges")}</li>
        </ul>
        <CheckField
          id="upload-tips-hide"
          label={t("family.upload.tips-hide")}
          checked={tipsHidden}
          onChange={(hide) => (hide ? onHideTips() : undefined)}
          testId="upload-tips-hide"
        />
        <Button
          className="mt-4 min-h-12 w-full"
          onClick={openCamera}
          data-testid="upload-open-camera"
        >
          {t("family.upload.open-camera")}
        </Button>
      </SheetPanel>
    </div>
  );
}

/** The label of a checklist item code (BR4.11). */
export function itemLabelKey(code: string): TextKey {
  return (DOCUMENT_TYPES as readonly string[]).includes(code)
    ? typeLabelKey(code)
    : (`family.upload.item.${code}` as TextKey);
}

/** "What we still need": present, needed and optional items (W8 step 1). */
export function DocChecklist({ checklist }: { readonly checklist: Checklist }) {
  const items: [string, TextKey][] = [
    ...checklist.present.map((c) => [c, "family.upload.checklist.added"] as [string, TextKey]),
    ...checklist.missing.map((c) => [c, "family.upload.checklist.needed"] as [string, TextKey]),
    ...checklist.optional.map((c) => [c, "family.upload.checklist.optional"] as [string, TextKey]),
  ];
  if (items.length === 0) return null;
  return (
    <section
      aria-labelledby="upload-checklist-heading"
      className="mt-6"
      data-testid="upload-checklist"
    >
      <h2 id="upload-checklist-heading" className="text-lg font-semibold">
        {t("family.upload.checklist-heading")}
      </h2>
      <ul className="mt-2 space-y-1">
        {items.map(([code, state]) => (
          <li key={`${code}-${state}`} data-testid={`upload-checklist-${code}`}>
            {t(itemLabelKey(code))} · {t(state)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The handlers of the page prompts (W8 step 3). */
export interface PromptActions {
  readonly keep: (fileId: string) => void;
  readonly removeFile: (fileId: string) => void;
  readonly skipPage: (pageId: string) => void;
  readonly retake: (pageId: string, file: File) => void;
  readonly addPage: () => void;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** The document a prompt names, from the listed files of that document. */
function documentName(prompt: PagePrompt, rows: readonly FileRowModel[]): string {
  const row = rows.find((r) => r.documentId === prompt.documentId && r.documentType);
  return lowerFirst(t(typeLabelKey(row?.documentType ?? "unclassified-bill")));
}

/** The text of a page prompt, or undefined for a prompt shown on its row instead. */
export function promptText(prompt: PagePrompt, rows: readonly FileRowModel[]): string {
  const document = documentName(prompt, rows);
  const page = prompt.pageNumber ?? 1;
  switch (prompt.prompt) {
    case "not-a-hospital-document":
      return t("family.upload.prompt.not-hospital");
    case "unreadable":
    case "read-failed":
      return tf("family.upload.prompt.unreadable", { page, document });
    case "missing-page": {
      const missing = prompt.missingPageNumbers ?? [page];
      const total = Math.max(...missing);
      return tf("family.upload.prompt.missing-page", { page: missing.join(", "), total });
    }
    case "duplicate-page":
      return tf("family.upload.prompt.duplicate-page", { page });
    case "out-of-order":
      return tf("family.upload.prompt.out-of-order", {
        document,
        order: (prompt.orderUsed ?? []).join(", "),
      });
    case "confirm-type":
      return tf("family.upload.prompt.confirm-type", { document });
    case "summary-bill":
      return t("family.upload.prompt.summary-bill");
  }
}

/** The page prompts with their single calls (W8 step 3). */
export function PagePrompts({
  prompts,
  rows,
  actions,
  hasReport,
}: {
  readonly prompts: readonly PagePrompt[];
  readonly rows: readonly FileRowModel[];
  readonly actions: PromptActions;
  readonly hasReport: boolean;
}) {
  const retakeInput = useRef<HTMLInputElement>(null);
  const [retaking, setRetaking] = useState<string | undefined>();
  if (prompts.length === 0) return null;
  return (
    <ul className="mt-4 space-y-2" data-testid="upload-prompts">
      {prompts.map((p, i) => (
        <li
          key={`${p.prompt}-${p.pageId ?? p.fileId ?? p.documentId}-${i}`}
          className="card"
          data-testid={`upload-prompt-${p.prompt}`}
        >
          <p>{promptText(p, rows)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {p.prompt === "not-a-hospital-document" && p.fileId ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => actions.removeFile(p.fileId!)}
                  data-testid="upload-prompt-remove"
                >
                  {t("family.upload.row.remove")}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => actions.keep(p.fileId!)}
                  data-testid="upload-prompt-keep"
                >
                  {t("family.upload.prompt.keep")}
                </Button>
              </>
            ) : null}
            {(p.prompt === "unreadable" || p.prompt === "read-failed") && p.pageId ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setRetaking(p.pageId);
                    retakeInput.current?.click();
                  }}
                  data-testid="upload-prompt-retake"
                >
                  {t("family.upload.prompt.retake")}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => actions.skipPage(p.pageId!)}
                  data-testid="upload-prompt-skip"
                >
                  {t("family.upload.prompt.skip-page")}
                </Button>
              </>
            ) : null}
            {p.prompt === "missing-page" ? (
              <Button variant="secondary" onClick={actions.addPage} data-testid="upload-prompt-add">
                {t("family.upload.prompt.add-it")}
              </Button>
            ) : null}
            {p.prompt === "summary-bill" && hasReport ? (
              <FamilyLink
                href="/report/letters"
                className="text-primary underline"
                data-testid="upload-prompt-letter"
              >
                {t("family.upload.prompt.request-letter")}
              </FamilyLink>
            ) : null}
          </div>
        </li>
      ))}
      <li hidden>
        <input
          ref={retakeInput}
          type="file"
          accept="image/*,application/pdf"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file && retaking) actions.retake(retaking, file);
            setRetaking(undefined);
          }}
          data-testid="upload-retake-input"
        />
      </li>
    </ul>
  );
}
