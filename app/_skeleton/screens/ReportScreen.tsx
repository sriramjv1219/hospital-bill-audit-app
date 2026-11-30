"use client";

// Report screen: the stub report from GET /api/report, labelled as a test report, with
// the rule and reference versions (BR10.4, NFR5.1). "Download PDF" builds the PDF on this
// device and sends nothing to the server (ADR-007, FR10.3; US5.4).
import Link from "next/link";
import { useEffect, useState } from "react";
import { t } from "@/text/catalogue";
import { api } from "../api";
import type { ReportView } from "../pdf";
import { ErrorList } from "./ErrorList";

/** The file name of the downloaded PDF. */
export const PDF_FILE_NAME = "hospital-bill-check-test-report.pdf";

/** Saves bytes as a file through a temporary object URL; nothing leaves the device. */
export function saveFile(bytes: Uint8Array, name: string, doc: Document = document): void {
  const url = URL.createObjectURL(
    new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
  );
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  doc.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportScreen() {
  const [report, setReport] = useState<ReportView | undefined>();
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | undefined>();
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    let live = true;
    void api<ReportView>("GET", "/report").then((result) => {
      if (!live) return;
      if (result.ok) setReport(result.data);
      else setErrors([result.message]);
    });
    return () => {
      live = false;
    };
  }, []);

  async function downloadPdf() {
    if (!report) return;
    // The writer is loaded only on tap (Q2 A).
    const { buildReportPdf } = await import("../pdf");
    saveFile(buildReportPdf(report), PDF_FILE_NAME);
    setNotice(t("report.pdf-ready"));
  }

  async function end(method: "DELETE" | "POST", path: string) {
    const result = await api(method, path);
    if (!result.ok) return setErrors([result.message]);
    setReport(undefined);
    setEnded(true);
  }

  if (ended) {
    return (
      <section
        className="card flex flex-col gap-3"
        aria-labelledby="report-ended"
        data-testid="report-ended"
      >
        <h1 id="report-ended" className="text-2xl font-semibold">
          {t("report.ended")}
        </h1>
        <Link href="/" className="btn btn-primary" data-testid="report-start-again">
          {t("report.start-again")}
        </Link>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="report-heading">
      <h1 id="report-heading" className="text-2xl font-semibold">
        {t("report.heading")}
      </h1>
      <ErrorList messages={errors} testId="report-errors" />
      {!report && errors.length === 0 && <p role="status">{t("common.loading")}</p>}
      {report && (
        <article className="card flex flex-col gap-3" data-testid="report-content">
          <p
            className="w-fit rounded-full border border-border-input px-3 py-1 text-sm font-semibold"
            data-testid="report-stub-label"
          >
            {t("report.stub-label")}
          </p>
          <p data-testid="report-summary">{t("report.stub-summary")}</p>
          <h2 className="text-lg font-semibold">{t("report.checks-heading")}</h2>
          <ul className="flex flex-col gap-1" data-testid="report-checks">
            {report.checks.map((check) => (
              <li key={check.checkId} className="flex justify-between gap-4">
                <span>{check.checkId}</span>
                <span>{t("report.check-not-run")}</span>
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt>{t("report.finding-count")}</dt>
            <dd data-testid="report-finding-count">{report.findingCount}</dd>
            <dt>{t("report.rule-version")}</dt>
            <dd data-testid="report-rule-version">{report.ruleLibraryVersion}</dd>
            <dt>{t("report.reference-versions")}</dt>
            <dd data-testid="report-reference-versions">
              {Object.entries(report.referenceDataVersions)
                .map(([name, version]) => `${name} ${version}`)
                .join(", ")}
            </dd>
            <dt>{t("report.generated-at")}</dt>
            <dd>{report.generatedAt}</dd>
          </dl>
        </article>
      )}
      {notice && (
        <p role="status" data-testid="report-pdf-notice">
          {notice}
        </p>
      )}
      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="button"
          className="btn btn-primary"
          onClick={downloadPdf}
          disabled={!report}
          data-testid="report-download-pdf"
        >
          {t("report.download-pdf")}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => end("POST", "/session/finish")}
          data-testid="report-finish"
        >
          {t("report.finish")}
        </button>
        <button
          type="button"
          className="btn btn-destructive"
          onClick={() => end("DELETE", "/session")}
          data-testid="report-discard"
        >
          {t("report.discard")}
        </button>
      </div>
    </section>
  );
}
