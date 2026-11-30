"use client";

// Upload screen (US2.1, thin version): choose bill files, send each in 4 MiB chunks with
// progress, then start the check.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { t } from "@/text/catalogue";
import { api } from "../api";
import { uploadFile } from "../upload";
import { ErrorList } from "./ErrorList";

interface FileRow {
  readonly key: string;
  readonly name: string;
  readonly percent: number;
  readonly state: "sending" | "done" | "failed";
  readonly message?: string;
}

export function UploadScreen() {
  const router = useRouter();
  const [chosen, setChosen] = useState<File[]>([]);
  const [rows, setRows] = useState<FileRow[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const setRow = (key: string, patch: Partial<FileRow>) =>
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  async function send() {
    if (chosen.length === 0) return setErrors([t("upload.none-chosen")]);
    setErrors([]);
    setBusy(true);
    const batch = chosen.map((file, i) => ({ file, key: `${rows.length + i}` }));
    setRows((prev) => [
      ...prev,
      ...batch.map(({ file, key }) => ({
        key,
        name: file.name,
        percent: 0,
        state: "sending" as const,
      })),
    ]);
    for (const { file, key } of batch) {
      const outcome = await uploadFile(file, api, (fraction) =>
        setRow(key, { percent: Math.round(fraction * 100) }),
      );
      if (outcome.ok) setRow(key, { state: "done", percent: 100 });
      else setRow(key, { state: "failed", message: outcome.message });
    }
    setChosen([]);
    setBusy(false);
  }

  async function startCheck() {
    setBusy(true);
    const started = await api("POST", "/processing");
    setBusy(false);
    if (!started.ok) return setErrors([started.message]);
    router.push("/progress");
  }

  const uploaded = rows.some((row) => row.state === "done");
  return (
    <section className="flex flex-col gap-4" aria-labelledby="upload-heading">
      <h1 id="upload-heading" className="text-2xl font-semibold">
        {t("upload.heading")}
      </h1>
      <ErrorList messages={errors} testId="upload-errors" />
      <div className="card flex flex-col gap-2">
        <label htmlFor="upload-files" className="font-semibold">
          {t("upload.choose")}
        </label>
        <p id="upload-hint" className="text-sm text-muted-foreground">
          {t("upload.hint")}
        </p>
        <input
          id="upload-files"
          type="file"
          multiple
          accept="application/pdf,image/*"
          aria-describedby="upload-hint"
          className="field-input"
          onChange={(event) => setChosen(Array.from(event.target.files ?? []))}
          data-testid="upload-file-input"
        />
        <button
          type="button"
          className="btn btn-secondary"
          onClick={send}
          disabled={busy}
          data-testid="upload-send"
        >
          {t("upload.send")}
        </button>
      </div>
      {rows.length > 0 && (
        <ul className="card flex flex-col gap-2" aria-live="polite" data-testid="upload-list">
          {rows.map((row) => (
            <li key={row.key} className="flex flex-col gap-1" data-testid="upload-row">
              <span className="font-medium">{row.name}</span>
              <span className="text-sm" data-testid="upload-row-state">
                {row.state === "sending" && `${t("upload.sending")} ${row.percent}%`}
                {row.state === "done" && t("upload.done")}
                {row.state === "failed" && `${t("upload.failed")}: ${row.message}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="btn btn-primary"
        onClick={startCheck}
        disabled={!uploaded || busy}
        data-testid="upload-start-check"
      >
        {t("upload.start-check")}
      </button>
    </section>
  );
}
