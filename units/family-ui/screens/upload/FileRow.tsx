"use client";
// One row of the upload list (W6 to W8; BR4.7 to BR4.9, BR4.11; frontend-components M3 `FileRow`,
// `PasswordForm`, `TypeSelect`). The row shows the name for files added in this tab, or the type
// and pages after a reload, and one status text. The password field is emptied after every try and
// when the page is hidden (BR2.9); the password is sent once and never kept.
import { useLayoutEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, tf, type TextKey } from "@/text/catalogue";
import { DOCUMENT_TYPES } from "@/units/family-ui/api/guards";
import type { FileRowModel } from "@/units/family-ui/upload/fileStatus";
import { refusalTextKey } from "@/units/family-ui/upload/limits";
import type { UnlockOutcome } from "@/units/family-ui/upload/UploadEngine";
import { CheckField } from "@/units/family-ui/parts/CheckField";
import { FieldError } from "@/units/family-ui/parts/FieldError";

/** The catalogue key of a document type's label. */
export function typeLabelKey(type: string): TextKey {
  return `family.upload.type.${(DOCUMENT_TYPES as readonly string[]).includes(type) ? type : "unclassified-bill"}` as TextKey;
}

/** "12 MB" for a size in bytes, rounded to whole megabytes (at least 1). */
export function sizeText(bytes: number): string {
  return tf("family.upload.size-mb", { size: Math.max(1, Math.round(bytes / 1_000_000)) });
}

function pagesText(pages: number): string {
  if (pages <= 0) return "";
  return pages === 1
    ? t("family.upload.row.one-page")
    : tf("family.upload.row.pages", { count: pages });
}

/** The status text of a row (W6 step 2, BR4.7, BR4.8). */
export function statusText(row: FileRowModel, online: boolean): string {
  const s = row.status;
  switch (s.kind) {
    case "queued":
    case "hashing":
      return t("family.upload.row.hashing");
    case "sending":
      return tf("family.upload.row.sending", { percent: s.percent });
    case "paused":
      return t(online ? "family.upload.row.paused" : "family.upload.row.paused-offline");
    case "failed":
      return t("family.upload.failed");
    case "unfinished":
      return tf("family.upload.row.unfinished", { size: sizeText(row.sizeBytes) });
    case "splitting":
      return t("family.upload.row.splitting");
    case "locked":
      return t("family.upload.locked");
    case "done":
    case "released": {
      const head = t(
        s.kind === "done" ? "family.upload.row.received" : "family.upload.row.released",
      );
      const pages = pagesText(s.pages);
      return pages ? `${head} · ${pages}` : head;
    }
    case "refused":
      return t(refusalTextKey(s.code));
  }
}

/** The handlers a row calls; the screen owns the calls. */
export interface FileRowActions {
  readonly retry: (localKey: string) => void;
  readonly remove: (localKey: string) => void;
  unlock(localKey: string, password: string): Promise<UnlockOutcome>;
  readonly setType: (fileId: string, documentType: string, allPhotos: boolean) => void;
}

/** The password form of a locked PDF (W8 step 4). */
function PasswordForm({
  row,
  unlock,
  remove,
}: {
  readonly row: FileRowModel;
  readonly unlock: FileRowActions["unlock"];
  readonly remove: FileRowActions["remove"];
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<TextKey | undefined>();
  const [busy, setBusy] = useState(false);
  const id = `upload-password-${row.localKey}`;
  // Emptied when Next.js hides the page (BR2.9; preserving-ui-state guide).
  useLayoutEffect(() => () => setPassword(""), []);
  const attemptsLeft = row.status.kind === "locked" ? row.status.attemptsLeft : undefined;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (password.length === 0) return setError("family.upload.password-needed");
    if (password.length > 1024) return setError("family.confirm.too-long");
    setBusy(true);
    setError(undefined);
    const sent = password;
    setPassword("");
    const outcome = await unlock(row.localKey, sent);
    setBusy(false);
    if (outcome === "wrong") setError("error.password-wrong");
    if (outcome === "failed") setError("family.common.something-wrong");
  }

  return (
    <form onSubmit={submit} noValidate className="mt-2" data-testid="upload-password-form">
      <label htmlFor={id} className="block font-medium">
        {t("family.upload.password-label")}
      </label>
      <Input
        id={id}
        type="password"
        value={password}
        maxLength={1024}
        onChange={(e) => setPassword(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className="mt-1"
        data-testid="upload-password"
      />
      <FieldError id={`${id}-error`} text={error ? t(error) : undefined} />
      {attemptsLeft !== undefined ? (
        <p className="mt-1 text-sm" data-testid="upload-attempts-left">
          {tf("family.upload.attempts-left", { count: attemptsLeft })}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="secondary"
          disabled={busy}
          data-testid="upload-password-open"
        >
          {t("family.upload.open")}
        </Button>
        <Button variant="link" onClick={() => remove(row.localKey)} data-testid="upload-skip-file">
          {t("family.upload.skip-file")}
        </Button>
      </div>
    </form>
  );
}

/** "Type: Hospital bill [Change]" with its select (W8 step 2). */
function TypeChange({
  row,
  setType,
}: {
  readonly row: FileRowModel;
  readonly setType: FileRowActions["setType"];
}) {
  const [open, setOpen] = useState(false);
  const [allPhotos, setAllPhotos] = useState(true);
  useLayoutEffect(() => () => setOpen(false), []);
  if (!row.fileId || !row.documentType) return null;
  const fileId = row.fileId;
  const id = `upload-type-${row.localKey}`;
  return (
    <div className="mt-1 text-sm">
      <span data-testid="upload-row-type">
        {tf("family.upload.type", { type: t(typeLabelKey(row.documentType)) })}
      </span>{" "}
      {open ? (
        <div className="mt-2">
          <label htmlFor={id} className="block font-medium">
            {t("family.upload.type-label")}
          </label>
          <select
            id={id}
            className="field-input mt-1 w-full"
            value={row.documentType}
            onChange={(e) => {
              setOpen(false);
              setType(fileId, e.target.value, row.mediaKind !== "pdf" && allPhotos);
            }}
            data-testid="upload-type-select"
          >
            {DOCUMENT_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(typeLabelKey(type))}
              </option>
            ))}
          </select>
          {row.mediaKind !== "pdf" ? (
            <CheckField
              id={`${id}-all`}
              label={t("family.upload.type-apply-all")}
              checked={allPhotos}
              onChange={setAllPhotos}
              testId="upload-type-apply-all"
            />
          ) : null}
        </div>
      ) : (
        <Button variant="link" onClick={() => setOpen(true)} data-testid="upload-type-change">
          {t("family.upload.type-change")}
        </Button>
      )}
    </div>
  );
}

/** One row of the list. */
export function FileRow({
  row,
  online,
  actions,
}: {
  readonly row: FileRowModel;
  readonly online: boolean;
  readonly actions: FileRowActions;
}) {
  const kind = row.status.kind;
  const busy = kind === "queued" || kind === "hashing" || kind === "sending";
  const title =
    row.name ??
    (row.documentType ? t(typeLabelKey(row.documentType)) : t("family.upload.this-file"));
  return (
    <li className="card" data-testid="upload-row" data-state={kind}>
      <p className="break-words font-medium" data-testid="upload-row-name">
        {title}
      </p>
      <p className="text-sm" data-testid="upload-row-state">
        {statusText(row, online)}
      </p>
      {kind === "done" || kind === "released" || kind === "splitting" ? (
        <TypeChange row={row} setType={actions.setType} />
      ) : null}
      {kind === "locked" ? (
        <PasswordForm row={row} unlock={actions.unlock} remove={actions.remove} />
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {kind === "paused" || kind === "failed" ? (
          <Button
            variant="secondary"
            onClick={() => actions.retry(row.localKey)}
            data-testid="upload-row-retry"
          >
            {t("family.common.try-again")}
          </Button>
        ) : null}
        {!busy && kind !== "locked" ? (
          <Button
            variant="link"
            onClick={() => actions.remove(row.localKey)}
            data-testid="upload-row-remove"
          >
            {t("family.upload.row.remove")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
