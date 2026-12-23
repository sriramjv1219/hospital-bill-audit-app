/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 41 (W18 step 4; BR5.2, BR5.3; NFR11.3, NFR12.1): the chart part's
// colour variables in the style attribute, the panel's empty and not-measured states, the table
// equal to the drawn series, the hidden drawing with its focusable box, and no animation under
// reduce motion. Synthetic figures only.
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { chartStyle, ChartTooltipContent } from "@/components/ui/chart";
import { ChartPanel, figureText, FiguresTable } from "@/units/internal-ui/quality/ChartPanel";
import { FigureChart } from "@/units/internal-ui/quality/FigureChart";
import {
  chartConfigOf,
  chartPointsOf,
  hasFigures,
  SERIES_COLOURS,
  type FigureRow,
  type FigureSeries,
} from "@/units/internal-ui/quality/figures";
import { asPercent } from "@/units/internal-ui/quality/panels";
import { REDUCE_MOTION_QUERY } from "@/units/internal-ui/quality/useReducedMotion";
import { t } from "@/text/catalogue";

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let reduced = false;
const listeners = new Set<() => void>();
beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
});
beforeEach(() => {
  reduced = false;
  listeners.clear();
  window.matchMedia = ((query: string) => ({
    matches: query === REDUCE_MOTION_QUERY ? reduced : false,
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
});

const SERIES: readonly FigureSeries[] = [
  { key: "accuracy", label: "Lines read correctly", color: SERIES_COLOURS.first },
  { key: "target", label: "Target", color: SERIES_COLOURS.target },
];
const ROWS: readonly FigureRow[] = [
  { key: "pdf", label: "PDF bills", values: { accuracy: 0.97, target: 0.95 } },
  { key: "photo", label: "Photo bills", values: { accuracy: undefined, target: 0.9 } },
];

describe("the chart part", () => {
  it("sets each series' colour as a custom property, and only for plain keys", () => {
    expect(
      chartStyle({
        accuracy: { label: "A", color: "var(--primary)" },
        "bad key": { label: "B", color: "red" },
      }),
    ).toEqual({ "--color-accuracy": "var(--primary)" });
  });

  it("draws the tooltip only when active, with each figure in words", () => {
    const { container, rerender } = render(
      <ChartTooltipContent active={false} payload={[]} format={asPercent} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <ChartTooltipContent
        active
        label="PDF bills"
        payload={[
          { dataKey: "accuracy", value: 0.97 },
          { dataKey: "target", value: null },
        ]}
        format={asPercent}
      />,
    );
    expect(screen.getByText("PDF bills")).toBeInTheDocument();
    expect(screen.getByText("accuracy: 97.0%")).toBeInTheDocument();
    expect(screen.queryByText(/target/)).toBeNull();
  });
});

describe("figures", () => {
  it("draws the same figures the table holds, with null for a missing one (never zero)", () => {
    const points = chartPointsOf(ROWS, SERIES);
    expect(points).toEqual([
      { label: "PDF bills", accuracy: 0.97, target: 0.95 },
      { label: "Photo bills", accuracy: null, target: 0.9 },
    ]);
    expect(chartConfigOf(SERIES).accuracy).toEqual({
      label: "Lines read correctly",
      color: "var(--primary)",
    });
  });

  it("knows when a panel has nothing to draw", () => {
    expect(hasFigures(ROWS, SERIES)).toBe(true);
    expect(hasFigures([{ key: "x", label: "x", values: { accuracy: undefined } }], SERIES)).toBe(
      false,
    );
    expect(hasFigures([], SERIES)).toBe(false);
  });

  it("says Not measured yet for an absent or broken figure", () => {
    expect(figureText(0.5, asPercent)).toBe("50.0%");
    expect(figureText(undefined, asPercent)).toBe(t("internal.chart.not-measured"));
    expect(figureText(Number.NaN, asPercent)).toBe(t("internal.chart.not-measured"));
  });
});

describe("FiguresTable", () => {
  it("has a caption and one cell per series figure, equal to the chart's points", () => {
    render(
      <FiguresTable
        caption="Reading by format"
        rowHeader="Format"
        series={SERIES}
        rows={ROWS}
        format={asPercent}
        extra={[{ header: "Bills", cell: () => "4" }]}
      />,
    );
    const table = screen.getByRole("table", { name: "Reading by format" });
    const rows = within(table).getAllByRole("row");
    expect(
      within(rows[0]!)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Format", "Lines read correctly", "Target", "Bills"]);
    const cells = rows
      .slice(1)
      .map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent));
    const points = chartPointsOf(ROWS, SERIES);
    expect(cells).toEqual(
      points.map((p) => [
        p.label,
        ...SERIES.map((s) =>
          typeof p[s.key] === "number"
            ? asPercent(p[s.key] as number)
            : t("internal.chart.not-measured"),
        ),
        "4",
      ]),
    );
  });
});

describe("ChartPanel", () => {
  it("says No test run yet and draws nothing before any run (S14)", () => {
    render(
      <ChartPanel
        testId="panel"
        title="Reading accuracy"
        caption="c"
        rowHeader="Format"
        series={SERIES}
        rows={ROWS}
        format={asPercent}
        empty
      />,
    );
    expect(screen.getByRole("heading", { name: "Reading accuracy" })).toBeInTheDocument();
    expect(screen.getByTestId("chart-nothing")).toHaveTextContent(t("internal.chart.no-run"));
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows the panel's not-measured words in place of a chart", () => {
    render(
      <ChartPanel
        testId="panel"
        title="Missed-issue rate"
        caption="c"
        rowHeader="Check"
        series={SERIES}
        rows={[]}
        format={asPercent}
        notMeasured={t("internal.dashboard.missed-none")}
      />,
    );
    expect(screen.getByTestId("chart-nothing")).toHaveTextContent(
      "Not measured yet: no test bill has a known error.",
    );
  });

  it("says Not measured yet when no row has a figure", () => {
    render(
      <ChartPanel
        testId="panel"
        title="T"
        caption="c"
        rowHeader="Check"
        series={SERIES}
        rows={[{ key: "x", label: "x", values: {} }]}
        format={asPercent}
      />,
    );
    expect(screen.getByTestId("chart-nothing")).toHaveTextContent(t("internal.chart.not-measured"));
  });

  it("draws the table at once and the chart from its own chunk", async () => {
    render(
      <ChartPanel
        testId="panel"
        title="Reading accuracy"
        caption="Reading by format"
        rowHeader="Format"
        series={SERIES}
        rows={ROWS}
        format={asPercent}
        percent
      />,
    );
    expect(screen.getByRole("table", { name: "Reading by format" })).toBeInTheDocument();
    expect(await screen.findByTestId("figure-chart")).toBeInTheDocument();
  });
});

describe("FigureChart", () => {
  it("hides the drawing from screen readers and keeps nothing inside it focusable", async () => {
    const { container } = render(
      <FigureChart title="Reading accuracy" series={SERIES} rows={ROWS} format={asPercent} />,
    );
    const box = screen.getByRole("group", { name: /Reading accuracy chart/ });
    expect(box).toHaveAttribute("tabindex", "0");
    const hidden = box.querySelector('[aria-hidden="true"]')!;
    expect(hidden).not.toBeNull();
    await waitFor(() => expect(hidden.querySelector('[tabindex="0"]')).toBeNull());
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector('[data-slot="chart"]')).toHaveStyle({
      "--color-accuracy": "var(--primary)",
    });
  });

  it("opens the tooltip on focus and moves it with the arrow keys", () => {
    render(<FigureChart title="T" series={SERIES} rows={ROWS} format={asPercent} />);
    const box = screen.getByTestId("figure-chart");
    expect(box).toHaveAttribute("data-focus-index", "");
    act(() => box.focus());
    expect(box).toHaveAttribute("data-focus-index", "0");
    fireEvent.keyDown(box, { key: "ArrowRight" });
    expect(box).toHaveAttribute("data-focus-index", "1");
    fireEvent.keyDown(box, { key: "ArrowRight" });
    expect(box).toHaveAttribute("data-focus-index", "1");
    fireEvent.keyDown(box, { key: "ArrowLeft" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box).toHaveAttribute("data-focus-index", "0");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveAttribute("data-focus-index", "");
    act(() => box.blur());
    expect(box).toHaveAttribute("data-focus-index", "");
  });

  it("animates normally and not at all under reduce motion", () => {
    const { unmount } = render(
      <FigureChart title="T" series={SERIES} rows={ROWS} format={asPercent} />,
    );
    expect(screen.getByTestId("figure-chart")).toHaveAttribute("data-animated", "true");
    unmount();
    reduced = true;
    render(<FigureChart title="T" series={SERIES} rows={ROWS} format={asPercent} />);
    expect(screen.getByTestId("figure-chart")).toHaveAttribute("data-animated", "false");
  });

  it("treats a browser without matchMedia as reduce motion", () => {
    const saved = window.matchMedia;
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
    render(<FigureChart title="T" series={SERIES} rows={ROWS} format={asPercent} percent />);
    expect(screen.getByTestId("figure-chart")).toHaveAttribute("data-animated", "false");
    window.matchMedia = saved;
  });
});
