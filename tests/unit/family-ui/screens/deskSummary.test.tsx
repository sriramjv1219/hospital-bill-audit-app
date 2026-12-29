/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 37 (W19; BR7.8, BR7.11; NFR Req R-11; OQ-FU9): M8, the Billing
// Desk Summary full screen, from the report and on a direct load. Synthetic reports only.
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import { DeskSummaryFull, DeskSummaryPage } from "@/units/family-ui/screens/desk/DeskSummaryFull";
import { ReportScreen } from "@/units/family-ui/screens/report/ReportScreen";
import { DESK_FULL_SCREEN_ID } from "@/units/family-ui/screens/report/ReportParts";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/report",
}));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, prefetch: _p, children, ...rest }: Record<string, unknown>) => {
    void _p;
    return (
      <a href={href as string} {...(rest as Record<string, string>)}>
        {children as React.ReactNode}
      </a>
    );
  },
}));

const progress = (over: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    jobState: "completed",
    steps: [],
    reportReady: true,
    tooLong: false,
    firstLookReady: true,
    failedPages: 0,
    ...over,
  },
});

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  fake = new FakeApi().install();
  window.history.replaceState(null, "", "/report");
});
afterEach(() => fake.restore());

describe("from the report, drawn from memory (W19)", () => {
  it("opens with its h1 focused, makes no request, and Close returns focus", async () => {
    fake.on("GET /api/report", { status: 200, body: fullReport() });
    renderScreen(<ReportScreen />);
    await screen.findByTestId("report-content");
    const before = fake.requests.length;
    fireEvent.click(document.getElementById(DESK_FULL_SCREEN_ID)!);
    const desk = await screen.findByTestId("desk-full");
    expect(window.location.pathname).toBe("/report/desk-summary");
    expect(screen.getByTestId("desk-heading")).toHaveFocus();
    expect(desk).toHaveTextContent("Please correct: Synthetic finding 1");
    expect(desk).toHaveTextContent("Please explain: Synthetic finding 2");
    // No step indicator on this screen (OQ-FU9).
    expect(screen.queryByTestId("step-indicator")).toBeNull();
    fireEvent.click(screen.getByTestId("desk-close"));
    await waitFor(() => expect(screen.queryByTestId("desk-full")).toBeNull());
    await waitFor(() => expect(document.getElementById(DESK_FULL_SCREEN_ID)).toHaveFocus());
    expect(fake.requests.length).toBe(before);
  });
});

describe("DeskSummaryFull", () => {
  it("draws the two groups in large text, or still checking", () => {
    const onClose = jest.fn();
    const { rerender } = renderScreen(<DeskSummaryFull report={fullReport()} onClose={onClose} />);
    const desk = screen.getByTestId("desk-full");
    expect(desk).toHaveClass("text-2xl");
    expect(within(desk).getByText(TEXT["family.desk.please-correct"])).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("desk-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(
      <DeskSummaryFull report={fullReport({ deskStillChecking: true })} onClose={onClose} />,
    );
    expect(screen.getByTestId("desk-full")).toHaveTextContent(TEXT["family.report.still-checking"]);
  });
});

describe("a direct load of /report/desk-summary (BR7.11)", () => {
  it("learns the report from the server, then Close goes to /report", async () => {
    fake
      .on("GET /api/progress", progress())
      .on("GET /api/report", { status: 200, body: fullReport() });
    renderScreen(<DeskSummaryPage />);
    expect(screen.getByTestId("desk-loading")).toBeInTheDocument();
    await screen.findByTestId("desk-full");
    await waitFor(() => expect(screen.getByTestId("desk-heading")).toHaveFocus());
    fireEvent.click(screen.getByTestId("desk-close"));
    expect(mockRouter.push).toHaveBeenCalledWith("/report");
  });

  it("goes to /report when no full report is ready yet", async () => {
    fake.on("GET /api/progress", progress({ reportReady: false, jobState: "running" }));
    renderScreen(<DeskSummaryPage />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/report"));
  });

  it("goes to consent when the gate isn't passed", async () => {
    fake.on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"));
    renderScreen(<DeskSummaryPage />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/consent"));
  });

  it("shows a failure with Try again, which reads again", async () => {
    fake.on("GET /api/progress", [failWith(503, "STORE_UNAVAILABLE"), progress()]);
    fake.on("GET /api/report", { status: 200, body: fullReport() });
    renderScreen(<DeskSummaryPage />);
    expect(await screen.findByTestId("desk-load-failed")).toHaveTextContent(
      TEXT["family.common.load-failed"],
    );
    fireEvent.click(screen.getByTestId("desk-try-again"));
    await screen.findByTestId("desk-full");
  });

  it("draws at once from memory when the tab holds the report", async () => {
    renderScreen(<DeskSummaryPage />, { actions: [{ type: "report", report: fullReport() }] });
    expect(await screen.findByTestId("desk-full")).toBeInTheDocument();
  });
});
