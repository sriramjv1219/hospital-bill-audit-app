"use client";

import { useId, useRef, useState } from "react";
import { MAX_TEST_BILL_PAGES } from "@/contracts/shared/testSet/testSet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { CallPacer } from "@/units/internal-ui/api/callPacer";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import {
  fileSource,
  uploadPage,
  type LocalRefusal,
  type PageSource,
  type UploadProgress,
} from "@/units/internal-ui/uploads/uploadFile";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * `ChunkedUploader` (internal-ui frontend-components section 3; W11 step 3, W14; NFR1.7; code-
 * generation Step 33): one page file at a time to the bill's own upload routes, with its page
 * number, a progress line, and the SHA-256 of each page sent. While no residency decision is in
 * force the API answers REAL_BILLS_NOT_ALLOWED; the uploader then says page uploads are closed and
 * why (D4 item 2), with the residency page for ops, and the refusal itself is not changed.
 */
export const RESIDENCY_PAGE = "/internal/admin/residency";

const LOCAL_TEXT: Readonly<Record<LocalRefusal, TextKey>> = {
  WRONG_TYPE: "internal.upload.wrong-type",
  EMPTY: "internal.upload.empty",
  TOO_LARGE: "internal.upload.too-large",
  BAD_PAGE_NUMBER: "internal.upload.bad-page",
};

/** The progress line of an upload. */
export function progressText(progress: UploadProgress): string {
  switch (progress.step) {
    case "opening":
      return t("internal.upload.opening");
    case "sending":
      return tf("internal.upload.sending", { chunk: progress.chunk, of: progress.of });
    case "resending":
      return tf("internal.upload.resending", { chunk: progress.chunk, attempt: progress.attempt });
    case "paused":
      return t("internal.upload.paused");
    case "completing":
      return t("internal.upload.completing");
  }
}

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "sending"; readonly progress: UploadProgress }
  | { readonly kind: "local"; readonly refusal: LocalRefusal }
  | { readonly kind: "refused"; readonly error: CallFailure }
  | { readonly kind: "closed" }
  | { readonly kind: "ended" };

/** The first page number not yet taken, or 1. */
export function nextFreePage(taken: readonly number[]): number {
  for (let n = 1; n <= MAX_TEST_BILL_PAGES; n += 1) if (!taken.includes(n)) return n;
  return 1;
}

export function ChunkedUploader({
  testBillId,
  pagePath,
  taken,
  onUploaded,
  canSeeResidency = true,
  client = tabClient(),
  pacer,
  sleep,
  sourceOf = fileSource,
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  /** The page numbers the bill already has. */
  readonly taken: readonly number[];
  readonly onUploaded: (page: { readonly pageNumber: number; readonly sha256: string }) => void;
  readonly canSeeResidency?: boolean;
  readonly client?: ApiClient;
  readonly pacer?: CallPacer;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly sourceOf?: (file: File) => PageSource;
}) {
  const base = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [pageText, setPageText] = useState<string | undefined>(undefined);
  const [file, setFile] = useState<File | undefined>(undefined);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [sharedPacer] = useState(() => pacer ?? new CallPacer(undefined, sleep));
  const page = pageText ?? String(nextFreePage(taken));
  const sending = state.kind === "sending";

  if (state.kind === "ended") return <SessionEnded pagePath={pagePath} />;

  const send = async () => {
    if (!file || sending) return;
    const pageNumber = Number(page);
    setState({ kind: "sending", progress: { step: "opening" } });
    const outcome = await uploadPage(
      { testBillId, pageNumber, file: sourceOf(file) },
      {
        client,
        pacer: sharedPacer,
        ...(sleep ? { sleep } : {}),
        onProgress: (progress) => setState({ kind: "sending", progress }),
      },
    );
    if (outcome.ok) {
      setState({ kind: "idle" });
      setFile(undefined);
      setPageText(undefined);
      if (fileRef.current) fileRef.current.value = "";
      onUploaded({ pageNumber: outcome.pageNumber, sha256: outcome.sha256 });
      return;
    }
    if ("local" in outcome) {
      setState({ kind: "local", refusal: outcome.local });
      return;
    }
    if (outcome.error.kind === "session-ended") setState({ kind: "ended" });
    else if (outcome.error.code === "REAL_BILLS_NOT_ALLOWED") setState({ kind: "closed" });
    else setState({ kind: "refused", error: outcome.error });
  };

  return (
    <section className="flex flex-col gap-3" data-testid="uploader" aria-busy={sending}>
      <h2 className="text-lg font-semibold">{t("internal.upload.heading")}</h2>
      <p className="text-sm text-muted-foreground">{t("internal.upload.hint")}</p>
      {state.kind === "closed" ? (
        <div role="alert" data-testid="uploads-closed" className="flex flex-col gap-1">
          <p>{t("internal.upload.closed")}</p>
          {canSeeResidency ? (
            <p>
              <InternalLink href={RESIDENCY_PAGE} prefetch={false}>
                {t("internal.upload.residency-link")}
              </InternalLink>
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${base}-page`}>{t("internal.upload.page-number")}</Label>
        <Input
          id={`${base}-page`}
          inputMode="numeric"
          className="max-w-32"
          value={page}
          disabled={sending}
          onChange={(e) => setPageText(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${base}-file`}>{t("internal.upload.file")}</Label>
        <input
          ref={fileRef}
          id={`${base}-file`}
          type="file"
          accept=".pdf,.png,application/pdf,image/png"
          className="min-h-11"
          data-testid="uploader-file"
          disabled={sending}
          onChange={(e) => {
            setFile(e.target.files?.[0]);
            if (state.kind !== "closed") setState({ kind: "idle" });
          }}
        />
      </div>
      {state.kind === "local" ? (
        <p role="alert" data-testid="uploader-local">
          {t(LOCAL_TEXT[state.refusal])}
        </p>
      ) : null}
      {state.kind === "refused" ? <ErrorSummary error={state.error} /> : null}
      {state.kind === "sending" ? (
        <p role="status" data-testid="uploader-progress">
          {progressText(state.progress)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void send()} disabled={!file || sending}>
          {sending ? t("internal.sending") : t("internal.upload.send")}
        </Button>
        {!file && !sending ? (
          <p className="text-sm" data-testid="uploader-disabled-reason">
            {t("internal.upload.choose-first")}
          </p>
        ) : null}
      </div>
    </section>
  );
}
