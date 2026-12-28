"use client";

// Report screen: the report content from GET /api/report, drawn minimally part by part with
// the rule, reference and wording versions (findings-report plan Step 21; NFR5.1, NFR7.6). Every
// text is a React text node, never markup. "Download PDF" builds the PDF on this device and sends
// nothing to the server (ADR-007, FR10.3; US5.4). family-ui (U8) replaces this screen.
import Link from "next/link";
import { useEffect, useState } from "react";
import { t } from "@/text/catalogue";
import { api } from "../api";
import type { ReportView } from "../pdf";
import { reportOutline, versionLines } from "../reportOutline";
import { ErrorList } from "./ErrorList";

/** The test IDs of the version lines, in `versionLines` order. */
const VERSION_TEST_IDS = [
  "report-rule-version",
  "report-reference-versions",
  "report-content-version",
  "report-generated-at",
];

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
  // How the session ended: undefined while it is open; then whether deletion was confirmed (CN-SP12).
  const [ended, setEnded] = useState<{ readonly deleted: boolean } | undefined>();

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
    const result = await api<{ deleted?: unknown }>(method, path);
    if (!result.ok) return setErrors([result.message]);
    setReport(undefined);
    setEnded({ deleted: result.data?.deleted === true });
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
        <p data-testid="report-ended-deletion" role="status">
          {t(ended.deleted ? "report.deleted" : "report.deletion-pending")}
        </p>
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
        <article className="card flex flex-col gap-4" data-testid="report-content">
          {reportOutline(report).map((part) => (
            <section
              key={part.id}
              className="flex flex-col gap-1"
              aria-labelledby={`report-part-${part.id}`}
              data-testid={`report-part-${part.id}`}
              data-state={part.stillChecking ? "still-checking" : "ready"}
            >
              <h2 id={`report-part-${part.id}`} className="text-lg font-semibold">
                {part.heading}
              </h2>
              {part.paragraphs.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
            </section>
          ))}
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
            data-testid="report-versions"
          >
            {versionLines(report).map((line, i) => (
              <div key={i} className="contents">
                <dt>{line.label}</dt>
                <dd data-testid={VERSION_TEST_IDS[i]}>{line.value}</dd>
              </div>
            ))}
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
