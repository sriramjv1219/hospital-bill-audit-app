"use client";

// Progress screen: polls GET /api/progress every 3 seconds (D-CD2) and shows each step;
// moves to the report when it is ready.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { t, type TextKey } from "@/text/catalogue";
import { api } from "../api";
import { startPolling, type ProgressView } from "../progress";
import { ErrorList } from "./ErrorList";

export function ProgressScreen() {
  const router = useRouter();
  const [progress, setProgress] = useState<ProgressView | undefined>();
  const [errors, setErrors] = useState<string[]>([]);

  useEffect(
    () =>
      startPolling({
        fetchProgress: () => api<ProgressView>("GET", "/progress"),
        onProgress: (next) => {
          setProgress(next);
          if (next.reportReady) router.push("/report");
        },
        onError: (failure) => setErrors([failure.message]),
      }),
    [router],
  );

  const ended =
    progress &&
    !progress.reportReady &&
    progress.jobState !== "running" &&
    progress.jobState !== "queued";
  return (
    <section className="flex flex-col gap-4" aria-labelledby="progress-heading">
      <h1 id="progress-heading" className="text-2xl font-semibold">
        {t("progress.heading")}
      </h1>
      <ErrorList messages={errors} testId="progress-errors" />
      {!progress && errors.length === 0 && <p role="status">{t("common.loading")}</p>}
      {progress && (
        <ol className="card flex flex-col gap-2" aria-live="polite" data-testid="progress-steps">
          {progress.steps.map(({ step, state }) => (
            <li
              key={step}
              className="flex justify-between gap-4"
              data-testid={`progress-step-${step}`}
            >
              <span>{t(`progress.step.${step}` as TextKey)}</span>
              <span className="font-medium" data-testid={`progress-step-${step}-state`}>
                {t(`progress.state.${state}` as TextKey)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {progress && progress.failedPages > 0 && (
        <p className="card" data-testid="progress-failed-pages">
          {t("progress.failed-pages")}
        </p>
      )}
      {ended && <ErrorList messages={[t("progress.job-failed")]} testId="progress-job-failed" />}
      {progress?.reportReady && (
        <Link href="/report" className="btn btn-primary" data-testid="progress-open-report">
          {t("progress.open-report")}
        </Link>
      )}
      {errors.length > 0 && (
        <Link href="/" className="text-primary underline" data-testid="progress-back-to-start">
          {t("common.back-to-start")}
        </Link>
      )}
    </section>
  );
}
