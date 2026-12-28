/**
 * @jest-environment jsdom
 */
// The four skeleton screens rendered in jsdom (plan Step 15; NFR12.1): what each sends,
// what it shows, and that error text comes from the catalogue by code.
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { subtle } from "node:crypto";
import type { ReactNode } from "react";
import { ProgressScreen } from "@/app/_skeleton/screens/ProgressScreen";
import { PDF_FILE_NAME, ReportScreen } from "@/app/_skeleton/screens/ReportScreen";
import { StartScreen } from "@/app/_skeleton/screens/StartScreen";
import { UploadScreen } from "@/app/_skeleton/screens/UploadScreen";
import { TEXT, TEXT_VERSIONS } from "@/text/catalogue";
import markupReport from "@/tests/fixtures/synthetic/findings-report/report-content-markup.json";

const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/** A fake same-origin server: each call takes the next reply for its method and path. */
function fakeFetch(routes: Record<string, Reply | Reply[]>) {
  const calls: { method: string; url: string; init: RequestInit }[] = [];
  const fetchMock = jest.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    calls.push({ method, url, init });
    const entry = routes[`${method} ${url}`];
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift()! : entry[0]) : entry;
    const status = reply?.status ?? 500;
    const headers = new Map(
      Object.entries(reply?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    if (reply?.body !== undefined) headers.set("content-type", "application/json");
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
      json: async () => reply?.body ?? { code: "INTERNAL" },
    } as unknown as Response;
  });
  globalThis.fetch = fetchMock as never;
  return { calls, fetchMock };
}

const PROGRESS_DONE = {
  jobState: "completed",
  steps: ["read", "bill-model", "checks", "findings", "report"].map((step) => ({
    step,
    state: "done",
  })),
  reportReady: true,
  firstLookReady: true,
  tooLong: false,
  failedPages: 0,
};

/** A synthetic report whose first line description holds markup and script text (NFR7.6). */
const REPORT = markupReport;
const MARKUP = markupReport.lineAppendix.rows[0].textAsRead;
const PART_IDS = [
  "limitations",
  "summary",
  "breakdown",
  "findings",
  "appendix",
  "checks",
  "next-steps",
  "desk-summary",
  "disclaimers",
];

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", { value: { subtle }, configurable: true });
  }
});

beforeEach(() => {
  push.mockReset();
});

describe("StartScreen", () => {
  it("starts the session on load and shows what is missing before sending anything", async () => {
    const { calls } = fakeFetch({ "POST /api/session": { status: 201 } });
    render(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-continue")).toBeEnabled());
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/session"]);
    fireEvent.click(screen.getByTestId("start-continue"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(TEXT["start.need-notice"]);
    expect(alert).toHaveTextContent(TEXT["start.need-consent"]);
    expect(alert).toHaveTextContent(TEXT["start.need-authorised"]);
    expect(calls).toHaveLength(1);
  });

  it("offers the three adult declarations for someone else 18 or over, and a guardian for a minor", async () => {
    fakeFetch({ "POST /api/session": { status: 201 } });
    render(<StartScreen />);
    expect(screen.queryByTestId("start-adult")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(TEXT["start.relationship"]), {
      target: { value: "parent" },
    });
    expect(screen.getByTestId("start-adult-consent")).toBeInTheDocument();
    expect(screen.getByTestId("start-adult-cannot-decide")).toBeInTheDocument();
    expect(screen.getByLabelText(TEXT["start.adult.passed-away.parent"])).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("start-minor"));
    expect(screen.getByTestId("start-guardian")).toBeInTheDocument();
    expect(screen.queryByTestId("start-adult")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("start-minor"));
    fireEvent.click(screen.getByTestId("start-deceased"));
    expect(screen.getByLabelText(TEXT["start.adult.passed-away.parent"])).toBeChecked();
  });

  it("records consent and declarations, then goes to the upload screen", async () => {
    const { calls } = fakeFetch({
      "POST /api/session": { status: 201 },
      "POST /api/consent": { status: 204 },
      "POST /api/declaration": { status: 204 },
    });
    render(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-continue")).toBeEnabled());
    fireEvent.click(screen.getByLabelText(TEXT["start.notice-shown"]));
    fireEvent.click(screen.getByLabelText(TEXT["start.processing-consent"]));
    fireEvent.click(screen.getByLabelText(TEXT["start.authorised-to-share"]));
    fireEvent.click(screen.getByTestId("start-continue"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/upload"));
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      noticeShown: true,
      processingConsent: true,
      noticeVersion: TEXT_VERSIONS.notice,
      consentWordingVersion: TEXT_VERSIONS.consentWording,
    });
    expect(JSON.parse(String(calls[2].init.body))).toMatchObject({
      relationship: "self",
      authorisedToShare: true,
    });
  });

  it("shows the catalogue text for the server's code, never the server's message", async () => {
    fakeFetch({
      "POST /api/session": { status: 201 },
      "POST /api/consent": {
        status: 401,
        body: { code: "SESSION_INVALID", message: "raw server text" },
      },
    });
    render(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-continue")).toBeEnabled());
    fireEvent.click(screen.getByTestId("start-notice-shown"));
    fireEvent.click(screen.getByTestId("start-processing-consent"));
    fireEvent.click(screen.getByTestId("start-authorised"));
    fireEvent.click(screen.getByTestId("start-continue"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(TEXT["error.session-invalid"]);
    expect(alert).not.toHaveTextContent("raw server text");
    expect(push).not.toHaveBeenCalled();
  });

  it("shows an error when the session cannot start", async () => {
    fakeFetch({ "POST /api/session": { status: 403, body: { code: "ORIGIN_REJECTED" } } });
    render(<StartScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT["error.origin-rejected"]);
    expect(screen.getByTestId("start-continue")).toBeDisabled();
  });
});

function madeUpFile(size: number, name = "made-up-bill.pdf") {
  const bytes = new Uint8Array(size).map((_, i) => i % 251);
  const file = new File([bytes], name, { type: "application/pdf" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.slice().buffer });
  return file;
}

describe("UploadScreen", () => {
  it("asks for a file when none is chosen and keeps Start check disabled", async () => {
    fakeFetch({});
    render(<UploadScreen />);
    fireEvent.click(screen.getByTestId("upload-send"));
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT["upload.none-chosen"]);
    expect(screen.getByTestId("upload-start-check")).toBeDisabled();
  });

  it("uploads a chosen file in chunks, then starts the check and moves to progress", async () => {
    const fileId = `fil_${"A".repeat(22)}`;
    const { calls } = fakeFetch({
      "POST /api/uploads": { status: 201, body: { fileId, chunkSize: 4_194_304 } },
      [`PATCH /api/uploads/${fileId}`]: { status: 204 },
      [`POST /api/uploads/${fileId}/complete`]: { status: 200 },
      "POST /api/processing": { status: 202 },
    });
    render(<UploadScreen />);
    fireEvent.change(screen.getByLabelText(TEXT["upload.choose"]), {
      target: { files: [madeUpFile(1200)] },
    });
    fireEvent.click(screen.getByTestId("upload-send"));
    await waitFor(() =>
      expect(screen.getByTestId("upload-row-state")).toHaveTextContent(TEXT["upload.done"]),
    );
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect((patch.init.headers as Record<string, string>)["Upload-Offset"]).toBe("0");
    fireEvent.click(screen.getByTestId("upload-start-check"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/progress"));
  });

  it("shows the limit text when the server refuses a file", async () => {
    fakeFetch({
      "POST /api/uploads": { status: 409, body: { code: "LIMIT_FILE_SIZE", limit: 25_000_000 } },
    });
    render(<UploadScreen />);
    fireEvent.change(screen.getByTestId("upload-file-input"), {
      target: { files: [madeUpFile(10)] },
    });
    fireEvent.click(screen.getByTestId("upload-send"));
    await waitFor(() =>
      expect(screen.getByTestId("upload-row-state")).toHaveTextContent(
        TEXT["error.limit-file-size"],
      ),
    );
    expect(screen.getByTestId("upload-start-check")).toBeDisabled();
  });

  it("shows the catalogue text when processing cannot start", async () => {
    const fileId = `fil_${"B".repeat(22)}`;
    fakeFetch({
      "POST /api/uploads": { status: 201, body: { fileId, chunkSize: 4_194_304 } },
      [`PATCH /api/uploads/${fileId}`]: { status: 204 },
      [`POST /api/uploads/${fileId}/complete`]: { status: 200 },
      "POST /api/processing": { status: 409, body: { code: "JOB_RUNNING" } },
    });
    render(<UploadScreen />);
    fireEvent.change(screen.getByTestId("upload-file-input"), {
      target: { files: [madeUpFile(10)] },
    });
    fireEvent.click(screen.getByTestId("upload-send"));
    await waitFor(() => expect(screen.getByTestId("upload-start-check")).toBeEnabled());
    fireEvent.click(screen.getByTestId("upload-start-check"));
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT["error.job-running"]);
  });
});

describe("ProgressScreen", () => {
  it("shows every step and moves to the report when it is ready", async () => {
    fakeFetch({ "GET /api/progress": { status: 200, body: PROGRESS_DONE } });
    render(<ProgressScreen />);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/report"));
    expect(screen.getByTestId("progress-step-read-state")).toHaveTextContent(
      TEXT["progress.state.done"],
    );
    expect(screen.getByTestId("progress-open-report")).toHaveAttribute("href", "/report");
  });

  it("says when pages could not be read", async () => {
    fakeFetch({ "GET /api/progress": { status: 200, body: { ...PROGRESS_DONE, failedPages: 1 } } });
    render(<ProgressScreen />);
    expect(await screen.findByTestId("progress-failed-pages")).toHaveTextContent(
      TEXT["progress.failed-pages"],
    );
  });

  it("shows that the job failed, and the error text with a way back when polling fails", async () => {
    fakeFetch({
      "GET /api/progress": {
        status: 200,
        body: { ...PROGRESS_DONE, jobState: "failed", reportReady: false },
      },
    });
    const { unmount } = render(<ProgressScreen />);
    expect(await screen.findByTestId("progress-job-failed")).toBeInTheDocument();
    unmount();
    fakeFetch({ "GET /api/progress": { status: 401, body: { code: "SESSION_INVALID" } } });
    render(<ProgressScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT["error.session-invalid"]);
    expect(screen.getByTestId("progress-back-to-start")).toHaveAttribute("href", "/");
  });
});

describe("ReportScreen", () => {
  beforeEach(() => {
    URL.createObjectURL = jest.fn(() => "blob:made-up");
    URL.revokeObjectURL = jest.fn();
  });

  it("shows every report part in order with its heading, and every version", async () => {
    fakeFetch({ "GET /api/report": { status: 200, body: REPORT } });
    render(<ReportScreen />);
    const content = await screen.findByTestId("report-content");
    const parts = Array.from(content.querySelectorAll("[data-testid^='report-part-']"));
    expect(parts.map((p) => p.getAttribute("data-testid"))).toEqual(
      PART_IDS.map((id) => `report-part-${id}`),
    );
    expect(parts.every((p) => p.getAttribute("data-state") === "ready")).toBe(true);
    expect(
      screen.getByRole("heading", { level: 2, name: TEXT["report.part.summary"] }),
    ).toBeVisible();
    expect(screen.getByTestId("report-part-checks")).toHaveTextContent(
      `${TEXT["report.checks-performed"]}: The same charge appears more than once (chk_dup-01)`,
    );
    expect(screen.getByTestId("report-part-next-steps")).toHaveTextContent(
      "Expect a reply within 2 days",
    );
    expect(screen.getByTestId("report-rule-version")).toHaveTextContent("1.2026-12-02");
    expect(screen.getByTestId("report-reference-versions")).toHaveTextContent(
      "nppa-ceiling 2026-11",
    );
    expect(screen.getByTestId("report-content-version")).toHaveTextContent("text-2026.12.2");
    expect(screen.getByTestId("report-generated-at")).toHaveTextContent("9 Dec 2026, 10:04 IST");
  });

  it("shows markup from the bill as literal text nodes, never as elements (NFR7.6)", async () => {
    fakeFetch({ "GET /api/report": { status: 200, body: REPORT } });
    const { container } = render(<ReportScreen />);
    const appendix = await screen.findByTestId("report-part-appendix");
    expect(appendix).toHaveTextContent(MARKUP);
    expect(container.querySelector("script, img")).toBeNull();
    expect((window as unknown as { __markup?: number }).__markup).toBeUndefined();
    // Every paragraph holds a single text node and no child element.
    for (const p of Array.from(container.querySelectorAll("[data-testid^='report-part-'] p"))) {
      expect(p.children).toHaveLength(0);
      expect(Array.from(p.childNodes).every((n) => n.nodeType === Node.TEXT_NODE)).toBe(true);
    }
  });

  it("shows the still-checking text for a part that is not ready", async () => {
    const pending = {
      ...REPORT,
      lineAppendix: { ...REPORT.lineAppendix, state: "still-checking" },
    };
    fakeFetch({ "GET /api/report": { status: 200, body: pending } });
    render(<ReportScreen />);
    const appendix = await screen.findByTestId("report-part-appendix");
    expect(appendix).toHaveAttribute("data-state", "still-checking");
    expect(appendix).toHaveTextContent(TEXT["report.still-checking"]);
    expect(appendix).not.toHaveTextContent("GLOVES STERILE 7.5");
  });

  it("builds the PDF on the device and sends nothing to the server", async () => {
    const { calls } = fakeFetch({ "GET /api/report": { status: 200, body: REPORT } });
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    render(<ReportScreen />);
    await screen.findByTestId("report-content");
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    expect(await screen.findByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["report.pdf-ready"],
    );
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    const anchor = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe(PDF_FILE_NAME);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET /api/report"]);
    click.mockRestore();
  });

  it("discards everything with DELETE /api/session and shows that it is deleted", async () => {
    const { calls } = fakeFetch({
      "GET /api/report": { status: 200, body: REPORT },
      "DELETE /api/session": { status: 202, body: { deleted: true } },
    });
    render(<ReportScreen />);
    await screen.findByTestId("report-content");
    await act(async () => {
      fireEvent.click(screen.getByTestId("report-discard"));
    });
    expect(await screen.findByTestId("report-ended")).toHaveTextContent(TEXT["report.ended"]);
    expect(screen.getByTestId("report-ended-deletion")).toHaveTextContent(TEXT["report.deleted"]);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: "/api/session" });
  });

  it("finishes with POST /api/session/finish, and shows errors by code", async () => {
    fakeFetch({
      "GET /api/report": { status: 409, body: { code: "JOB_RUNNING" } },
      "POST /api/session/finish": { status: 401, body: { code: "SESSION_INVALID" } },
    });
    render(<ReportScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(TEXT["error.job-running"]);
    expect(screen.getByTestId("report-download-pdf")).toBeDisabled();
    fireEvent.click(screen.getByTestId("report-finish"));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(TEXT["error.session-invalid"]),
    );
  });
});
