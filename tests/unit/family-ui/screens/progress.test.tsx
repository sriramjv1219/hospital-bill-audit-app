/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 27 (W12, W13; US3.2, US3.3, US3.9; BR5.1 to BR5.5; FD R-12; S9 to
// S11, S39): M4 and the first look against a fake family API. Synthetic values only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT, tf } from "@/text/catalogue";
import { ProgressScreen } from "@/units/family-ui/screens/progress/ProgressScreen";
import { milestoneStates } from "@/units/family-ui/screens/progress/milestones";
import { resetPollClock } from "@/units/family-ui/journey/useProgressPoll";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/progress",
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

function progress(over: Record<string, unknown> = {}) {
  return {
    status: 200,
    body: {
      jobState: "running",
      steps: [
        { step: "read", state: "running" },
        { step: "bill-model", state: "pending" },
        { step: "checks", state: "pending" },
        { step: "findings", state: "pending" },
        { step: "report", state: "pending" },
      ],
      reportReady: false,
      tooLong: false,
      firstLookReady: false,
      failedPages: 0,
      ...over,
    },
  };
}

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  resetPollClock();
  fake = new FakeApi().install();
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

describe("milestoneStates (BR5.4)", () => {
  it("is done, current or waiting for each milestone", () => {
    const steps = (read: string, model: string, report: string) => ({
      steps: [
        { step: "read", state: read },
        { step: "bill-model", state: model },
        { step: "checks", state: "pending" },
        { step: "findings", state: report },
        { step: "report", state: report },
      ],
    });
    expect(milestoneStates(steps("running", "pending", "pending") as never)).toEqual([
      "current",
      "waiting",
      "waiting",
    ]);
    expect(milestoneStates(steps("done", "running", "pending") as never)).toEqual([
      "done",
      "current",
      "waiting",
    ]);
    expect(milestoneStates(steps("done", "pending", "done") as never)).toEqual([
      "done",
      "waiting",
      "done",
    ]);
    expect(milestoneStates({ steps: [] } as never)).toEqual(["waiting", "waiting", "waiting"]);
  });
});

describe("M4 progress", () => {
  it("draws the milestones and the estimate while the job runs (happy path, S9)", async () => {
    fake.on("GET /api/progress", progress());
    renderScreen(<ProgressScreen />);
    expect(await screen.findByTestId("progress-milestones")).toBeInTheDocument();
    expect(screen.getByTestId("progress-milestone-read-state")).toHaveTextContent(
      TEXT["family.progress.state.current"],
    );
    expect(screen.getByTestId("progress-milestone-checks-state")).toHaveTextContent(
      TEXT["family.progress.state.waiting"],
    );
    expect(screen.getByTestId("progress-estimate")).toHaveTextContent(
      tf("family.progress.estimate", { minutes: 10 }),
    );
  });

  it("announces a milestone change in the polite region", async () => {
    jest.useFakeTimers();
    fake.on("GET /api/progress", [
      progress(),
      progress({
        steps: [
          { step: "read", state: "done" },
          { step: "bill-model", state: "running" },
        ],
      }),
    ]);
    renderScreen(<ProgressScreen />);
    await act(() => jest.advanceTimersByTimeAsync(0));
    expect(screen.getByTestId("progress-milestones")).toBeInTheDocument();
    await act(() => jest.advanceTimersByTimeAsync(3_000));
    await waitFor(() =>
      expect(screen.getByTestId("progress-announce")).toHaveTextContent(
        tf("family.progress.milestone-state", {
          name: TEXT["family.progress.milestone.read"],
          state: TEXT["family.progress.state.done"],
        }),
      ),
    );
  });

  it("goes straight to /report on reportReady and says the full report is ready (FD R-12)", async () => {
    fake.on(
      "GET /api/progress",
      progress({ jobState: "completed", reportReady: true, firstLookReady: true }),
    );
    renderScreen(<ProgressScreen />);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/report"));
    expect(screen.getByTestId("progress-announce")).toHaveTextContent(
      TEXT["family.progress.full-ready"],
    );
    expect(fake.sent("GET", "/api/first-look")).toHaveLength(0);
  });

  it("shows the first look with figures and topics once it is ready (S10)", async () => {
    fake.on("GET /api/progress", progress({ firstLookReady: true })).on("GET /api/first-look", {
      status: 200,
      body: {
        count: 2,
        topics: ["Room rent", "Pharmacy"],
        totalBilled: 18_400_00,
        largestCategories: ["Pharmacy"],
      },
    });
    renderScreen(<ProgressScreen />);
    expect(await screen.findByTestId("progress-first-look")).toBeInTheDocument();
    expect(screen.getByTestId("progress-heading")).toHaveTextContent(
      TEXT["family.progress.first-look-heading"],
    );
    expect(screen.getByTestId("progress-topics")).toHaveTextContent("Room rent");
    expect(screen.getByTestId("progress-largest")).toHaveTextContent("Pharmacy");
    expect(screen.getByTestId("progress-confirm-details")).toHaveAttribute("href", "/confirm");
    expect(screen.getByTestId("progress-announce")).toHaveTextContent(
      TEXT["family.progress.first-look-ready"],
    );
  });

  it("says nothing stood out when the first look counts none", async () => {
    fake
      .on("GET /api/progress", progress({ firstLookReady: true }))
      .on("GET /api/first-look", { status: 200, body: { count: 0, topics: [] } });
    renderScreen(<ProgressScreen />);
    expect(await screen.findByTestId("progress-nothing")).toHaveTextContent(
      TEXT["family.progress.nothing-stood-out"],
    );
  });

  it("reads progress again when the first look answers 404", async () => {
    fake
      .on("GET /api/progress", [
        progress({ firstLookReady: true }),
        progress({ jobState: "completed", reportReady: true }),
      ])
      .on("GET /api/first-look", failWith(404, "NOT_FOUND"));
    renderScreen(<ProgressScreen />);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/report"));
  });

  it("goes back to /upload when there is no job yet (S39), and to /consent on a gate", async () => {
    fake.on("GET /api/progress", failWith(404, "NOT_FOUND"));
    const first = renderScreen(<ProgressScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/upload"));
    first.unmount();
    fake.on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"));
    renderScreen(<ProgressScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/consent"));
  });

  it("shows an error with 'Try again' when the read fails, and reads again", async () => {
    fake.on("GET /api/progress", [failWith(500, "INTERNAL"), progress()]);
    renderScreen(<ProgressScreen />);
    expect(await screen.findByTestId("progress-error")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("progress-error-retry"));
    expect(await screen.findByTestId("progress-milestones")).toBeInTheDocument();
    expect(screen.queryByTestId("progress-error")).not.toBeInTheDocument();
  });

  it("offers 'Try again' on a failed job and sends the retry (S11)", async () => {
    fake
      .on("GET /api/progress", [progress({ jobState: "failed" }), progress()])
      .on("POST /api/processing/retry", { status: 202 });
    renderScreen(<ProgressScreen />);
    expect(await screen.findByTestId("progress-failed")).toHaveTextContent(
      TEXT["family.progress.failed"],
    );
    expect(screen.queryByTestId("progress-discard")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("progress-try-again"));
    await waitFor(() => expect(fake.sent("POST", "/api/processing/retry")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("progress-failed")).not.toBeInTheDocument());
  });

  it("treats a 409 on retry as a job already running, and other failures as an error", async () => {
    fake
      .on("GET /api/progress", progress({ jobState: "failed" }))
      .on("POST /api/processing/retry", [failWith(409, "JOB_RUNNING"), failWith(500, "INTERNAL")]);
    renderScreen(<ProgressScreen />);
    fireEvent.click(await screen.findByTestId("progress-try-again"));
    await waitFor(() => expect(fake.sent("GET", "/api/progress").length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByTestId("progress-error")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("progress-try-again"));
    expect(await screen.findByTestId("progress-error")).toBeInTheDocument();
  });

  it("offers Discard on a timed-out job and ends the tab with the discarded view", async () => {
    fake
      .on("GET /api/progress", progress({ jobState: "timed-out", failedPages: 2 }))
      .on("DELETE /api/session", { status: 200, body: { deleted: true } });
    const replace = jest.fn();
    renderScreen(<ProgressScreen />, { replace });
    expect(await screen.findByTestId("progress-timed-out")).toBeInTheDocument();
    expect(screen.getByTestId("progress-failed-pages")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("progress-discard"));
    fireEvent.click(await screen.findByTestId("progress-discard-dialog-confirm"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=discarded"));
  });

  it("keeps the screen with an error when Discard fails, and says 'still deleting' when not done", async () => {
    fake
      .on("GET /api/progress", progress({ jobState: "timed-out" }))
      .on("DELETE /api/session", [
        failWith(500, "INTERNAL"),
        { status: 200, body: { deleted: false } },
      ]);
    const replace = jest.fn();
    renderScreen(<ProgressScreen />, { replace });
    fireEvent.click(await screen.findByTestId("progress-discard"));
    fireEvent.click(await screen.findByTestId("progress-discard-dialog-confirm"));
    // The Discard dialog (Step 42) keeps itself open with the error, and nothing ends.
    expect(await screen.findByTestId("progress-discard-dialog-failed")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("progress-discard-dialog-confirm"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=discarded-deleting"));
  });

  it("says 'Taking longer than usual' when the server says so", async () => {
    fake.on("GET /api/progress", progress({ tooLong: true }));
    renderScreen(<ProgressScreen />);
    expect(await screen.findByTestId("progress-estimate")).toHaveTextContent(
      TEXT["family.progress.longer"],
    );
  });
});
