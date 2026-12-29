"use client";
// Share or download (family-ui code generation Step 41; W20; US5.4, US5.11; BR7.2 to BR7.5, BR2.6;
// NFR8.4, NFR11.7, NFR11.10; S16, S17, S19; performance design section 4, steps 1, 2, 6 and 7).
// On the tap the PDF module is loaded with `import()` (no font to fetch: the PDF fonts decision of
// 2026-12-29) and the file is built on this device from what the tab holds. "Preparing your report"
// is announced after 1 s. On a phone where `navigator.canShare({ files })` accepts the file, a
// "Share" button opens the share sheet (it needs a fresh tap); otherwise the file downloads through
// a temporary object URL revoked straight after the click. After 30 s, or if the writer fails, the
// failure text with "Try again" is shown and a late result is dropped. A started download or a
// completed share counts as saved; a cancelled share does not. Nothing is sent to anyone.
import { useCallback, useEffect, useRef, useState } from "react";
import type { GeneratedLetter, ReportContent } from "@/contracts/types/shapes";
import { revokeObjectUrl, trackObjectUrl } from "@/units/family-ui/journey/endTab";
import type { PdfOptions } from "./steps";

/** When "Preparing your report" is shown and announced (AC5.4.9). */
export const PREPARING_AFTER_MS = 1_000;
/** When a build that has not finished is given up (performance design section 4, step 7). */
export const SAVE_TIMEOUT_MS = 30_000;

/** What `SaveFlow` uses of the PDF module (`units/family-ui/pdf/index.ts`). */
export interface PdfModule {
  buildReportPdf(
    report: ReportContent,
    options?: PdfOptions & { readonly signal?: AbortSignal },
  ): Promise<Blob>;
  buildLetterPdf(
    letter: GeneratedLetter,
    edited?: string,
    control?: { readonly signal?: AbortSignal },
  ): Promise<Blob>;
  reportFileName(now?: Date): string;
  letterFileName(now?: Date): string;
}

/** Loads the PDF module on the tap; tests pass their own. */
export type LoadPdf = { (): Promise<PdfModule> };

/** The real loader: a dynamic `import()`, so the module is in no route's first load (NFR11.6). */
export const loadPdfModule: LoadPdf = () => import("@/units/family-ui/pdf");

/** What is being saved. */
export type SaveJob =
  | { readonly kind: "report"; readonly report: ReportContent; readonly options: PdfOptions }
  | { readonly kind: "letter"; readonly letter: GeneratedLetter; readonly edited?: string };

/** Where a save stands. */
export type SavePhase =
  | { readonly kind: "idle" }
  | { readonly kind: "building"; readonly preparing: boolean }
  | { readonly kind: "share"; readonly file: File }
  | { readonly kind: "saved" }
  | { readonly kind: "failed"; readonly reason: "load" | "build" };

/** Saves a file through a temporary object URL, revoked straight after the click (NFR8.4). */
export function downloadBlob(blob: Blob, name: string, doc: Document = document): void {
  const url = trackObjectUrl(URL.createObjectURL(blob));
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  doc.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    revokeObjectUrl(url);
  }
}

interface ShareNavigator {
  canShare?: (data: { files: File[] }) => boolean;
  share?(data: { files: File[]; title?: string }): Promise<void>;
}

/** True when this browser says it can share this file (AC5.11.1, AC5.11.2). */
export function canShareFile(
  file: File,
  nav: ShareNavigator = navigator as ShareNavigator,
): boolean {
  if (typeof nav.canShare !== "function" || typeof nav.share !== "function") return false;
  try {
    return nav.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/** True for a share the person closed without sharing (S16): not saved, not an error. */
function isCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** What the flow needs from its screen. */
export interface SaveFlowOptions {
  /** Called when the file was handed over: a started download or a completed share. */
  readonly onSaved?: () => void;
  /** False for a letter's "Download", which only downloads (W21 step 4). */
  readonly allowShare: boolean;
  /** True on a wide screen (1024 px and up), where the file always downloads. */
  readonly wide: boolean;
  readonly loadPdf?: LoadPdf;
  readonly now?: () => Date;
}

/** The save flow: `start` on the tap, `share` on the "Share" tap. */
export function useSaveFlow(options: SaveFlowOptions) {
  const [phase, setPhase] = useState<SavePhase>({ kind: "idle" });
  const attempt = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const control = useRef<AbortController | undefined>(undefined);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const clearTimers = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer);
    timers.current = [];
  }, []);

  // A screen left while building drops the build; no late result is used.
  useEffect(
    () => () => {
      attempt.current += 1;
      control.current?.abort();
      clearTimers();
    },
    [clearTimers],
  );

  const handOver = useCallback((blob: Blob, name: string) => {
    const { allowShare, wide, onSaved } = latest.current;
    if (allowShare && !wide && typeof File === "function") {
      const file = new File([blob], name, { type: "application/pdf" });
      // The share sheet needs a fresh tap: the first tap's permission has expired by now.
      if (canShareFile(file)) return setPhase({ kind: "share", file });
    }
    downloadBlob(blob, name);
    onSaved?.();
    setPhase({ kind: "saved" });
  }, []);

  const start = useCallback(
    async (job: SaveJob) => {
      attempt.current += 1;
      const mine = attempt.current;
      control.current?.abort();
      const stop = new AbortController();
      control.current = stop;
      clearTimers();
      setPhase({ kind: "building", preparing: false });
      const current = () => attempt.current === mine && !stop.signal.aborted;
      timers.current.push(
        setTimeout(() => {
          if (current()) setPhase({ kind: "building", preparing: true });
        }, PREPARING_AFTER_MS),
        setTimeout(() => {
          if (!current()) return;
          stop.abort();
          setPhase({ kind: "failed", reason: "build" });
        }, SAVE_TIMEOUT_MS),
      );
      const { loadPdf = loadPdfModule, now = () => new Date() } = latest.current;
      let pdf: PdfModule;
      try {
        pdf = await loadPdf();
      } catch {
        if (current()) {
          clearTimers();
          setPhase({ kind: "failed", reason: "load" });
        }
        return;
      }
      try {
        const blob =
          job.kind === "report"
            ? await pdf.buildReportPdf(job.report, { ...job.options, signal: stop.signal })
            : await pdf.buildLetterPdf(job.letter, job.edited, { signal: stop.signal });
        if (!current()) return;
        clearTimers();
        const name = job.kind === "report" ? pdf.reportFileName(now()) : pdf.letterFileName(now());
        handOver(blob, name);
      } catch {
        if (!current()) return;
        clearTimers();
        setPhase({ kind: "failed", reason: "build" });
      }
    },
    [clearTimers, handOver],
  );

  const share = useCallback(async () => {
    if (phase.kind !== "share") return;
    const file = phase.file;
    const nav = navigator as ShareNavigator;
    try {
      await nav.share!({ files: [file], title: file.name });
    } catch (error) {
      // A cancelled share is not saved and keeps the Share button (S16, AC5.11.3).
      if (isCancelled(error)) return;
      // A refused share downloads instead (AC5.11.2).
      downloadBlob(file, file.name);
    }
    latest.current.onSaved?.();
    setPhase({ kind: "saved" });
  }, [phase]);

  const reset = useCallback(() => setPhase({ kind: "idle" }), []);

  return { phase, start, share, reset };
}
