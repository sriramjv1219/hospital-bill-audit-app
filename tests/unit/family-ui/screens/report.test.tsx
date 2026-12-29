/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 33 (W16, W17; US3.3, US5.10 part, US6.7; BR6.10, BR7.1, BR7.2,
// BR7.11; FD R-02; S13, S39): M6 against a fake family API. Synthetic reports only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { resetPollClock } from "@/units/family-ui/journey/useProgressPoll";
import { anyStillChecking, ReportScreen } from "@/units/family-ui/screens/report/ReportScreen";
import { matchesFilter } from "@/units/family-ui/screens/report/ReportParts";
import { finding, fullReport } from "../../../fixtures/synthetic/family-ui/reports";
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

/** Desktop or phone for `matchMedia("(min-width: 1024px)")`. */
function setWide(wide: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }),
  });
}

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  resetPollClock();
  setWide(false);
  fake = new FakeApi().install();
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

async function shown(report = fullReport()) {
  fake.on("GET /api/report", { status: 200, body: report });
  let journey!: JourneyContextValue;
  renderScreen(<ReportScreen />, { onJourney: (j) => (journey = j) });
  await screen.findByTestId("report-content");
  return () => journey;
}

describe("M6 draws a full report as given (BR7.1)", () => {
  it("draws every part with the skeleton's test IDs, the save action and the versions", async () => {
    await shown();
    for (const part of [
      "limitations",
      "summary",
      "breakdown",
      "findings",
      "checks",
      "appendix",
      "desk-summary",
      "next-steps",
      "disclaimers",
    ]) {
      expect(screen.getByTestId(`report-part-${part}`)).toHaveAttribute("data-state", "ready");
    }
    expect(screen.getByTestId("report-download-pdf")).toHaveTextContent(
      TEXT["family.report.save-or-share"],
    );
    expect(screen.getByTestId("report-save-note")).toHaveTextContent(
      TEXT["family.report.save-note"],
    );
    expect(screen.getByTestId("report-rule-version")).toHaveTextContent("syn-rules-1");
    expect(screen.getByTestId("report-reference-versions")).toHaveTextContent("tariffs syn-ref-1");
    expect(screen.getByRole("table")).toHaveTextContent("₹39,000");
    expect(fake.sent("GET", "/api/report")).toHaveLength(1);
  });

  it("shows report text holding markup as literal text, never as elements", async () => {
    const markup = "<img src=x onerror=alert(1)> SYN";
    await shown(fullReport({ findings: [finding(1, { plainName: markup })] }));
    expect(screen.getAllByText(markup).length).toBeGreaterThan(0);
    expect(document.querySelector("[data-testid='report-content'] img")).toBeNull();
  });

  it("shows 'Still checking' in a part still checking and no save action (BR7.2)", async () => {
    fake.on("GET /api/progress", progress({ jobState: "running", reportReady: false }));
    await shown(fullReport({ stillChecking: ["checks"] }));
    expect(screen.getByTestId("report-part-checks-still-checking")).toHaveTextContent(
      TEXT["family.report.still-checking"],
    );
    expect(screen.queryByTestId("report-download-pdf")).toBeNull();
    expect(anyStillChecking(fullReport({ stillChecking: ["checks"] }))).toBe(true);
    expect(anyStillChecking(fullReport())).toBe(false);
  });

  it("draws nothing from an answer that fails its guard, with 'Try again' (BR7.1)", async () => {
    fake.on("GET /api/report", [
      { status: 200, body: { revision: 1, purpose: "full" } },
      { status: 200, body: fullReport() },
    ]);
    renderScreen(<ReportScreen />);
    const error = await screen.findByTestId("report-error");
    expect(error).toHaveTextContent(TEXT["family.common.something-wrong"]);
    expect(screen.queryByTestId("report-content")).toBeNull();
    fireEvent.click(screen.getByTestId("report-try-again"));
    expect(await screen.findByTestId("report-content")).toBeInTheDocument();
  });
});

describe("M6 routes by where the check stands (FD R-02; BR6.10, BR5.6)", () => {
  it("a first-look answer before the case is submitted asks for the details only", async () => {
    fake
      .on("GET /api/report", { status: 200, body: fullReport({ purpose: "first-look" }) })
      .on("GET /api/progress", progress({ reportReady: false }));
    renderScreen(<ReportScreen />);
    const box = await screen.findByTestId("report-details-needed");
    expect(box).toHaveTextContent(TEXT["family.report.details-needed"]);
    expect(screen.queryByTestId("report-download-pdf")).toBeNull();
    expect(screen.queryByTestId("report-finding")).toBeNull();
    fireEvent.click(screen.getByTestId("report-confirm-details"));
    expect(mockRouter.push).toHaveBeenCalledWith("/confirm");
  });

  it("S39: a 404 with no processing goes to /upload", async () => {
    fake
      .on("GET /api/report", failWith(404, "NOT_FOUND"))
      .on("GET /api/progress", failWith(404, "NOT_FOUND"));
    renderScreen(<ReportScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/upload"));
  });

  it("a running first job shows 'Still checking', then draws the report and announces it", async () => {
    fake
      .on("GET /api/report", [failWith(409, "JOB_RUNNING"), { status: 200, body: fullReport() }])
      .on("GET /api/progress", [progress({ jobState: "running", reportReady: false }), progress()]);
    let journey!: JourneyContextValue;
    renderScreen(<ReportScreen />, { onJourney: (j) => (journey = j) });
    await waitFor(() =>
      expect(screen.getByTestId("report-still-checking")).toHaveTextContent(
        TEXT["family.report.still-checking"],
      ),
    );
    await act(async () => {
      await journey.readProgress();
    });
    expect(await screen.findByTestId("report-content")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("report-announce")).toHaveTextContent(
        TEXT["family.report.full-ready"],
      ),
    );
  });

  it("a timed-out job shows the long wait with 'Try again' (POST /processing/retry)", async () => {
    fake
      .on("GET /api/report", failWith(409, "JOB_RUNNING"))
      .on("GET /api/progress", progress({ jobState: "timed-out", reportReady: false }))
      .on("POST /api/processing/retry", { status: 202 });
    renderScreen(<ReportScreen />);
    expect(await screen.findByTestId("report-timed-out")).toHaveTextContent(
      TEXT["family.progress.timed-out"],
    );
    fireEvent.click(screen.getByTestId("report-try-again-job"));
    await waitFor(() => expect(fake.sent("POST", "/api/processing/retry")).toHaveLength(1));
  });
});

describe("findings, the filter and the folded group (W16 step 2)", () => {
  const ONE = finding(1);
  const TWO = finding(2, { classText: "Worth asking", confidenceText: "Medium" });

  it("filters by class with the four radios and hides cards that do not match", async () => {
    await shown(fullReport({ findings: [ONE, TWO] }));
    const cards = () => screen.getAllByTestId("report-finding");
    expect(cards()).toHaveLength(2);
    fireEvent.click(screen.getByTestId("report-filter-worth-asking"));
    expect(cards()[0]!.closest("li")).not.toBeVisible();
    expect(cards()[1]!.closest("li")).toBeVisible();
    expect(matchesFilter(ONE, "explained")).toBe(false);
    fireEvent.click(screen.getByTestId("report-filter-explained"));
    expect(screen.getByTestId("report-filter-none")).toHaveTextContent(
      TEXT["family.report.no-findings-shown"],
    );
  });

  it("names each card by its text in full and folds 'Other things you may ask about (n)'", async () => {
    await shown(fullReport({ findings: [ONE], folded: [TWO] }));
    expect(
      // jsdom trims the screen-reader separators' spaces; a browser keeps them.
      screen.getByRole("link", {
        name: /^Likely error,\s?High confidence:\s?Synthetic finding 1,\s?₹4,000,\s?Ask the hospital$/,
      }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("report-folded")).toHaveTextContent(
      "Other things you may ask about (1)",
    );
  });

  it("'Fix a line' beside a waiting check opens the held lines (W16 step 7)", async () => {
    const journey = await shown(fullReport({ waiting: ["Room days against the stay"] }));
    expect(screen.getByTestId("report-not-run-waiting-for-confirmation")).toHaveTextContent(
      "Room days against the stay",
    );
    fireEvent.click(screen.getByTestId("report-fix-waiting"));
    expect(journey().state.linesReturnTo).toBe("/report");
    expect(journey().state.linesFilter).toBe("needs-look");
    expect(mockRouter.push).toHaveBeenCalledWith("/report/lines");
    fireEvent.click(screen.getByTestId("report-fix-a-line"));
    expect(journey().state.linesFilter).toBe("all");
  });

  it("the plan question sends PUT /plan and puts a failed choice back", async () => {
    fake.on("PUT /api/plan", [{ status: 204 }, failWith(503, "STORE_UNAVAILABLE")]);
    await shown();
    const plan = screen.getByTestId("report-plan");
    for (const input of within(plan).getAllByRole("radio")) expect(input).not.toBeChecked();
    fireEvent.click(screen.getByTestId("report-plan-not-decided"));
    await waitFor(() => expect(fake.sent("PUT", "/api/plan")).toHaveLength(1));
    expect(fake.sent("PUT", "/api/plan")[0]!.body).toEqual({ answer: "not-decided" });
    fireEvent.click(screen.getByTestId("report-plan-pay-as-billed"));
    await waitFor(() =>
      expect(screen.getByTestId("report-plan")).toHaveTextContent(
        TEXT["family.finding.save-failed"],
      ),
    );
    expect(screen.getByTestId("report-plan-not-decided")).toBeChecked();
  });
});

describe("regeneration and the change notice (W17; BR6.5; S13)", () => {
  it("keeps the report while updating, then shows the notice and moves focus to it", async () => {
    const ONE = finding(1);
    const TWO = finding(2);
    fake
      .on("GET /api/report", [
        { status: 200, body: fullReport({ revision: 1, findings: [ONE, TWO] }) },
        {
          status: 200,
          body: fullReport({ revision: 2, findings: [TWO], likelyErrors: 216_000 }),
        },
      ])
      .on("GET /api/progress", [progress({ jobState: "running", reportReady: false }), progress()]);
    let journey!: JourneyContextValue;
    renderScreen(<ReportScreen />, { onJourney: (j) => (journey = j) });
    await screen.findByTestId("report-content");
    await act(async () => {
      await journey.readProgress();
    });
    expect(await screen.findByTestId("report-updating")).toHaveTextContent(
      TEXT["family.report.updating"],
    );
    expect(screen.getAllByTestId("report-finding-updating").length).toBeGreaterThan(0);
    await act(async () => {
      await journey.readProgress();
    });
    const notice = await screen.findByTestId("report-notice");
    expect(notice).toHaveTextContent(
      "Your report was updated. 1 finding removed. Total potentially affected changed by ₹1,840.",
    );
    await waitFor(() => expect(notice).toHaveFocus());
    fireEvent.click(screen.getByTestId("report-notice-dismiss"));
    expect(screen.queryByTestId("report-notice")).toBeNull();
  });

  it("says the saved copy is out of date after a newer revision (BR7.5, S17)", async () => {
    const journey = await shown(fullReport({ revision: 3 }));
    act(() => journey().dispatch({ type: "saved", revision: 2 }));
    expect(screen.getByTestId("report-save-out-of-date")).toHaveTextContent(
      TEXT["family.report.changed-after-save"],
    );
  });
});

describe("the finding panel's placement (BR7.10)", () => {
  it("phone: a card opens the full view with a panel-only history entry; Back closes it", async () => {
    await shown();
    const push = jest.spyOn(window.history, "pushState");
    fireEvent.click(screen.getAllByTestId("report-finding")[1]!);
    expect(push).toHaveBeenCalledWith({ hbcPanel: true }, "");
    const heading = await screen.findByRole("heading", { level: 1, name: "Synthetic finding 2" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.queryByTestId("report-content")).toBeNull();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    });
    expect(await screen.findByTestId("report-content")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId("report-finding")[1]).toHaveFocus());
    push.mockRestore();
  });

  it("desktop: the right-hand panel shows the first finding, and a card button selects another", async () => {
    setWide(true);
    await shown();
    const side = screen.getByTestId("report-side-panel");
    expect(within(side).getByTestId("finding-heading")).toHaveTextContent("Synthetic finding 1");
    const cards = screen.getAllByTestId("report-finding");
    expect(cards[0]!.tagName).toBe("BUTTON");
    fireEvent.click(cards[1]!);
    expect(within(side).getByTestId("finding-heading")).toHaveTextContent("Synthetic finding 2");
    expect(cards[1]).toHaveAttribute("aria-pressed", "true");
  });
});

describe("the endings until Step 42 (the skeleton's in-place ending)", () => {
  it("Discard everything ends the session and shows that the documents were deleted", async () => {
    fake.on("DELETE /api/session", { status: 202, body: { deleted: true } });
    const journey = await shown();
    fireEvent.click(screen.getByTestId("report-discard"));
    expect(await screen.findByTestId("report-ended-deletion")).toHaveTextContent(
      TEXT["report.deleted"],
    );
    expect(journey().state.report).toBeUndefined();
  });

  it("I'm done answers 'being deleted' when deletion is not confirmed, and a failure ends nothing", async () => {
    fake.on("POST /api/session/finish", [
      failWith(503, "STORE_UNAVAILABLE"),
      { status: 200, body: { deleted: false } },
    ]);
    await shown();
    fireEvent.click(screen.getByTestId("report-finish"));
    expect(await screen.findByTestId("report-end-failed")).toBeInTheDocument();
    expect(screen.getByTestId("report-content")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("report-finish"));
    expect(await screen.findByTestId("report-ended-deletion")).toHaveTextContent(
      TEXT["report.deletion-pending"],
    );
  });
});
