/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 42 (W16 step 3, W18; S14; BR5.2, BR5.3): the run page and the
// dashboard from their API answers, with "No test run yet" before any run and "Not measured yet"
// for an absent figure, never zero. Synthetic runs only.
import "@testing-library/jest-dom";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { DashboardPage } from "@/units/internal-ui/quality/DashboardPage";
import {
  checkRowsOf,
  dashboardViewOf,
  ratingRowsOf,
  readingRows,
  runViewOf,
} from "@/units/internal-ui/quality/panels";
import { RunPage } from "@/units/internal-ui/quality/RunPage";
import { t } from "@/text/catalogue";
import { fakeClient, OPS_ID, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
// The chart chunk is tested on its own (chartPanel.test.tsx); here only the panels' text is read.
jest.mock("next/dynamic", () => ({ __esModule: true, default: () => () => null }));

const RUN_ID = "arn_SyntheticRunAAAAAAAAAA";
const RUN = {
  accuracyRunId: RUN_ID,
  runId: "run-e2e-1",
  ranAt: "2026-12-01T05:30:00.000Z",
  ruleLibraryVersion: "1.2026-01-01",
  serviceApproved: false,
  bills: 40,
  realBills: 0,
  lineAccuracyPdf: 0.97,
  lineAccuracyPhoto: 0.91,
  checksMeasured: 2,
  importedBy: OPS_ID,
  importedAt: "2026-12-01T06:00:00.000Z",
  withdrawnSince: 0,
};
const DETAIL = {
  ...RUN,
  perCheck: [
    {
      checkId: "chk_rx-02",
      billsWithError: 12,
      billsWithout: 30,
      precision: 0.92,
      missedIssueRate: 0.1,
    },
    {
      checkId: "chk_los-01",
      billsWithError: 0,
      billsWithout: 40,
      precision: 0,
      missedIssueRate: 0,
    },
  ],
};
const figure = (latest: number, target: number, flagged = false) => ({
  latest,
  trend: [{ accuracyRunId: RUN_ID, value: latest }],
  target,
  flagged,
});
const DASHBOARD = {
  state: "runs",
  latestRun: RUN,
  readingPdf: figure(0.97, 0.95),
  readingPhoto: figure(0.85, 0.9, true),
  missedIssueRate: 0.1,
  checks: [
    {
      ...figure(0.92, 0.9),
      checkId: "chk_rx-02",
      checkClass: "likely-error",
      billsWithError: 12,
      billsWithout: 30,
      missedIssueRate: 0.1,
    },
    {
      ...figure(0, 0.9, true),
      checkId: "chk_los-01",
      checkClass: "likely-error",
      billsWithError: 0,
      billsWithout: 40,
      missedIssueRate: 0,
    },
  ],
  coverage: {},
  runs: [RUN],
  pendingPromotions: [],
  ratings: {
    state: "available",
    ratings: {
      threshold: 5,
      totalRecords: 12,
      groups: [
        {
          hospital: "h",
          city: "c",
          procedure: "p",
          checkId: "chk_rx-02",
          records: 6,
          findings: 6,
          ratings: { helpful: 4, notHelpful: 1, wrong: 1, unrated: 0 },
          reasons: {},
        },
        {
          hospital: "h2",
          city: "c",
          procedure: "p",
          checkId: "chk_rx-02",
          records: 6,
          findings: 6,
          ratings: { helpful: 2, notHelpful: 2, wrong: 0, unrated: 2 },
          reasons: {},
        },
      ],
      other: { records: 0 },
    },
  },
};

describe("panel data", () => {
  it("reads the two reading rows with their targets, an odd figure not measured", () => {
    expect(readingRows(0.97, "x")).toEqual([
      expect.objectContaining({ key: "pdf", values: { accuracy: 0.97, target: 0.95 } }),
      expect.objectContaining({ key: "photo", values: { accuracy: undefined, target: 0.9 } }),
    ]);
  });

  it("leaves a check with no bill with its error not measured, never zero (W18 step 3)", () => {
    const rows = checkRowsOf(DETAIL.perCheck);
    expect(rows.map((r) => r.key)).toEqual(["chk_los-01", "chk_rx-02"]);
    expect(rows[0]!.values).toEqual({ precision: undefined, missed: undefined });
    expect(rows[1]!.values).toEqual({ precision: 0.92, missed: 0.1 });
    expect(checkRowsOf("nope")).toEqual([]);
    expect(checkRowsOf([{ checkId: "<b>" }])).toEqual([]);
  });

  it("answers no run for a run page answer that is not a run", () => {
    expect(runViewOf({ accuracyRunId: "../x" })).toBeUndefined();
    expect(runViewOf(DETAIL)?.summary.bills).toBe(40);
  });

  it("reads the dashboard before any run as no run (S14)", () => {
    expect(dashboardViewOf({ state: "no-run-yet", ratings: { state: "unavailable" } })).toEqual({
      noRun: true,
    });
    expect(dashboardViewOf(undefined)).toEqual({ noRun: true });
  });

  it("reads the panels, the missed rate absent when not measured, and the flags", () => {
    const view = dashboardViewOf(DASHBOARD);
    if (view.noRun) throw new Error("expected runs");
    expect(view.precision.find((r) => r.key === "chk_los-01")!.values.precision).toBeUndefined();
    expect(view.missed?.map((r) => r.key)).toEqual(["all", "chk_rx-02"]);
    expect(view.flagged).toEqual([t("internal.chart.photo")]);
    const none = dashboardViewOf({ ...DASHBOARD, missedIssueRate: undefined });
    expect(!none.noRun && none.missed).toBeUndefined();
  });

  it("sums the ratings per check, adds smaller groups, and is undefined when unavailable", () => {
    expect(ratingRowsOf(DASHBOARD.ratings)).toEqual([
      { key: "chk_rx-02", label: "chk_rx-02", values: { helpful: 6, notHelpful: 3, wrong: 1 } },
    ]);
    const withOther = ratingRowsOf({
      state: "available",
      ratings: {
        groups: [],
        other: { records: 7, ratings: { helpful: 3, notHelpful: 2, wrong: 2 } },
      },
    });
    expect(withOther).toEqual([
      expect.objectContaining({ key: "other", values: { helpful: 3, notHelpful: 2, wrong: 2 } }),
    ]);
    expect(ratingRowsOf({ state: "unavailable" })).toBeUndefined();
  });
});

describe("RunPage", () => {
  const PAGE = `/internal/quality/runs/${RUN_ID}`;

  it("shows the run's facts, its two panels and the bill counts", async () => {
    const fake = fakeClient({ "GET /accuracy-runs/{runId}": () => ready(DETAIL) });
    render(<RunPage runId={RUN_ID} pagePath={PAGE} client={fake.client} />);
    expect(await screen.findByTestId("run-bills")).toHaveTextContent(
      "40 bills: 0 real, 40 synthetic",
    );
    expect(fake.callsOf("GET /accuracy-runs/{runId}")[0]!.params).toEqual({ runId: RUN_ID });
    const checks = within(screen.getByTestId("run-checks"));
    const row = checks.getByRole("rowheader", { name: "chk_los-01" }).closest("tr")!;
    expect(within(row).getAllByText(t("internal.chart.not-measured"))).toHaveLength(2);
    expect(row).toHaveTextContent("40");
    expect(screen.getByTestId("run-withdrawn")).toHaveTextContent(t("internal.run.none-withdrawn"));
    expect(screen.getByRole("link", { name: t("internal.run.back") })).toHaveAttribute(
      "href",
      "/internal/quality/runs",
    );
  });

  it("says counts kept for bills withdrawn since, and no checks measured", async () => {
    const fake = fakeClient({
      "GET /accuracy-runs/{runId}": () => ready({ ...RUN, withdrawnSince: 2, perCheck: [] }),
    });
    render(<RunPage runId={RUN_ID} pagePath={PAGE} client={fake.client} />);
    expect(await screen.findByTestId("run-withdrawn")).toHaveTextContent(
      "2 bills since withdrawn (counts kept)",
    );
    expect(within(screen.getByTestId("run-checks")).getByTestId("chart-nothing")).toHaveTextContent(
      t("internal.run.no-checks"),
    );
  });

  it("shows Not found for an unknown run and a broken answer as missing", async () => {
    const gone = fakeClient({
      "GET /accuracy-runs/{runId}": () => refused({ status: 404, code: "NOT_FOUND" }),
    });
    const { unmount } = render(<RunPage runId={RUN_ID} pagePath={PAGE} client={gone.client} />);
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(
      "We could not find that item.",
    );
    unmount();
    const odd = fakeClient({ "GET /accuracy-runs/{runId}": () => ready({}) });
    render(<RunPage runId={RUN_ID} pagePath={PAGE} client={odd.client} />);
    expect(await screen.findByTestId("run-missing")).toBeInTheDocument();
  });
});

describe("DashboardPage", () => {
  it("S14: before any run, each of the four panels says No test run yet", async () => {
    const fake = fakeClient({
      "GET /dashboard": () =>
        ready({ state: "no-run-yet", ratings: { state: "unavailable" }, pendingPromotions: [] }),
    });
    render(<DashboardPage client={fake.client} />);
    await screen.findByTestId("panel-reading");
    for (const id of ["panel-reading", "panel-precision", "panel-missed", "panel-ratings"]) {
      expect(within(screen.getByTestId(id)).getByTestId("chart-nothing")).toHaveTextContent(
        "No test run yet",
      );
    }
    expect(screen.queryByTestId("dashboard-latest")).toBeNull();
  });

  it("shows a synthetic run's figures, the flag and the latest run's link", async () => {
    const fake = fakeClient({ "GET /dashboard": () => ready(DASHBOARD) });
    render(<DashboardPage client={fake.client} />);
    const reading = within(await screen.findByTestId("panel-reading"));
    expect(reading.getByRole("rowheader", { name: "PDF bills" }).closest("tr")).toHaveTextContent(
      "97.0%95.0%",
    );
    expect(screen.getByTestId("dashboard-flagged")).toHaveTextContent("Photo bills");
    expect(screen.getByRole("link", { name: t("internal.dashboard.open-run") })).toHaveAttribute(
      "href",
      `/internal/quality/runs/${RUN_ID}`,
    );
    const precision = within(screen.getByTestId("panel-precision"));
    const los = precision.getByRole("rowheader", { name: "chk_los-01" }).closest("tr")!;
    expect(los).toHaveTextContent(t("internal.chart.not-measured"));
    expect(within(screen.getByTestId("panel-ratings")).getByRole("table")).toHaveTextContent("6");
  });

  it("says the missed rate is not measured, and the ratings unavailable or empty", async () => {
    const fake = fakeClient({
      "GET /dashboard": () =>
        ready({
          ...DASHBOARD,
          missedIssueRate: undefined,
          checks: [],
          ratings: { state: "unavailable" },
        }),
    });
    const { unmount } = render(<DashboardPage client={fake.client} />);
    expect(
      within(await screen.findByTestId("panel-missed")).getByTestId("chart-nothing"),
    ).toHaveTextContent("Not measured yet: no test bill has a known error.");
    expect(
      within(screen.getByTestId("panel-precision")).getByTestId("chart-nothing"),
    ).toHaveTextContent(t("internal.dashboard.no-checks"));
    expect(
      within(screen.getByTestId("panel-ratings")).getByTestId("chart-nothing"),
    ).toHaveTextContent(t("internal.dashboard.ratings-unavailable"));
    unmount();
    const empty = fakeClient({
      "GET /dashboard": () =>
        ready({
          ...DASHBOARD,
          ratings: {
            state: "available",
            ratings: { groups: [], other: { records: "fewer than 5" } },
          },
        }),
    });
    render(<DashboardPage client={empty.client} />);
    expect(
      within(await screen.findByTestId("panel-ratings")).getByTestId("chart-nothing"),
    ).toHaveTextContent(t("internal.dashboard.ratings-none"));
  });

  it("offers Try again when the dashboard cannot be read", async () => {
    const fake = fakeClient({
      "GET /dashboard": () =>
        refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }),
    });
    render(<DashboardPage client={fake.client} />);
    expect(
      await screen.findByRole("button", { name: t("internal.try-again") }),
    ).toBeInTheDocument();
  });
});
