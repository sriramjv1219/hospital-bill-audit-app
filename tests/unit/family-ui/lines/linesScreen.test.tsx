/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 35 (W15; US3.5; BR2.6; NFR11.3, NFR11.4; Q3 A; performance design
// section 3): M6a, its drawing, search and filters against a fake family API. Synthetic lines.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { LineView } from "@/contracts/types/shapes";
import { TEXT, tf } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import type { JourneyAction } from "@/units/family-ui/journey/store";
import {
  CARD_HEIGHT,
  FIRST_DRAW,
  GROUP_HEADING_HEIGHT,
  groupsOf,
  LINES_DRAW_MODE,
  LinesScreen,
  PAGE_SIZE,
  reservedSize,
} from "@/units/family-ui/lines/LinesScreen";
import { POLL_INTERVAL_MS } from "@/units/family-ui/journey/useProgressPoll";
import { billLine, linesOf, manyLines } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "../screens/screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
// Counts the money cells drawn, so a keystroke's redraw can be measured per card (two per card).
const moneyRenders = { count: 0 };
jest.mock("@/units/family-ui/parts/Money", () => {
  const actual = jest.requireActual("@/units/family-ui/parts/Money");
  return {
    ...actual,
    Money: (props: Record<string, unknown>) => {
      moneyRenders.count += 1;
      return actual.Money(props);
    },
  };
});

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/report/lines",
}));

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  fake = new FakeApi().install();
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

async function shown(
  lines: readonly LineView[] | undefined,
  options: { actions?: JourneyAction[]; drawMode?: "all" | "paged" } = {},
) {
  // `undefined` keeps the GET /lines answers the test set itself.
  if (lines) fake.on("GET /api/lines", { status: 200, body: linesOf(lines) });
  let journey!: JourneyContextValue;
  renderScreen(<LinesScreen drawMode={options.drawMode} />, {
    actions: options.actions ?? [],
    onJourney: (j) => (journey = j),
  });
  await screen.findByTestId("lines-search");
  return () => journey;
}

const cards = () => screen.getAllByTestId("lines-card");
const visibleCards = () => cards().filter((c) => !c.hidden);

describe("the drawing rules (NFR11.3; performance design section 3)", () => {
  it("draws every line by default, the first 100 at once then the rest", async () => {
    expect(LINES_DRAW_MODE).toBe("all");
    expect(FIRST_DRAW).toBe(100);
    await shown(manyLines(260));
    // The second part is drawn in a transition; 260 cards in jsdom on a loaded CI runner can take
    // longer than waitFor's 1 s default, so the wait has its own budget (the assertion is unchanged).
    await waitFor(() => expect(cards()).toHaveLength(260), { timeout: 10_000 });
    expect(screen.getByTestId("lines-heading")).toHaveFocus();
    expect(screen.queryByTestId("lines-show-more")).toBeNull();
  });

  it("groups lines by page, each line keeping its place in the whole list", () => {
    const groups = groupsOf(manyLines(60));
    expect(groups.map((g) => [g.page, g.lines.length])).toEqual([
      [1, 25],
      [2, 25],
      [3, 10],
    ]);
    expect(groups[1]!.lines[0]!.number).toBe(26);
  });

  it("reserves a group's height from its visible lines, 'auto' only when nothing narrows", () => {
    expect(reservedSize(10, false, false)).toBe(
      `auto ${GROUP_HEADING_HEIGHT + 10 * CARD_HEIGHT.phone}px`,
    );
    expect(reservedSize(3, true, true)).toBe(`${GROUP_HEADING_HEIGHT + 3 * CARD_HEIGHT.desktop}px`);
  });

  it("paged mode shows 200 at a time with the count, against every match", async () => {
    expect(PAGE_SIZE).toBe(200);
    await shown(manyLines(450), { drawMode: "paged" });
    expect(cards()).toHaveLength(200);
    expect(screen.getByTestId("lines-showing")).toHaveTextContent("Showing 200 of 450 lines");
    fireEvent.click(screen.getByTestId("lines-show-more"));
    expect(cards()).toHaveLength(400);
    fireEvent.click(screen.getByTestId("lines-show-more"));
    expect(cards()).toHaveLength(450);
    expect(screen.queryByTestId("lines-show-more")).toBeNull();
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "oxygen" } });
    await waitFor(() => expect(cards()).toHaveLength(9));
  });
});

describe("search and filters work in memory (BR2.6)", () => {
  it("hides lines that don't match, hides empty pages and says how many match", async () => {
    await shown(manyLines(100));
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "OXYGEN" } });
    await waitFor(() => expect(visibleCards()).toHaveLength(2));
    expect(cards()).toHaveLength(100);
    expect(screen.getByTestId("lines-status")).toHaveTextContent(
      tf("family.lines.match-count", { count: 2 }),
    );
    const groups = screen.getAllByTestId("lines-group");
    expect(groups.map((g) => g.hidden)).toEqual([false, true, false, true]);
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "oxygen charge 8" } });
    await waitFor(() =>
      expect(screen.getByTestId("lines-status")).toHaveTextContent(TEXT["family.lines.match-one"]),
    );
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "nothing" } });
    await waitFor(() =>
      expect(screen.getByTestId("lines-none")).toHaveTextContent("No lines match ‘nothing’."),
    );
    // Nothing typed into the search ever leaves the device.
    expect(fake.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/lines"]);
  });

  it("a keystroke redraws only the cards whose visibility changes", async () => {
    await shown(manyLines(100));
    await waitFor(() => expect(cards()).toHaveLength(100));
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "oxygen" } });
    await waitFor(() => expect(visibleCards()).toHaveLength(2));
    moneyRenders.count = 0;
    // "oxygen c" matches the same two lines: no card's flags change, so no card redraws.
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "oxygen c" } });
    await waitFor(() =>
      expect(screen.getByTestId("lines-status")).toHaveTextContent(
        tf("family.lines.match-count", { count: 2 }),
      ),
    );
    expect(moneyRenders.count).toBe(0);
    // "oxygen charge 8" drops one line: only that card redraws (rate and amount cells).
    fireEvent.change(screen.getByTestId("lines-search"), { target: { value: "oxygen charge 8" } });
    await waitFor(() => expect(visibleCards()).toHaveLength(1));
    expect(moneyRenders.count).toBe(2);
  });

  it("filters to lines changed by you or needing a look, opening on the store's filter", async () => {
    await shown(manyLines(100), {
      actions: [{ type: "lines-return-to", to: "/report", filter: "needs-look" }],
    });
    expect(screen.getByTestId("lines-filter-needs-look")).toBeChecked();
    await waitFor(() => expect(visibleCards()).toHaveLength(1));
    expect(within(visibleCards()[0]!).getByTestId("lines-held")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("lines-filter-changed"));
    await waitFor(() =>
      expect(within(visibleCards()[0]!).getByTestId("lines-changed")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("lines-filter-all"));
    await waitFor(() => expect(visibleCards()).toHaveLength(100));
  });
});

describe("loading", () => {
  it("waits while the bill is still read (409) and reads again", async () => {
    jest.useFakeTimers();
    fake.on("GET /api/lines", [
      failWith(409, "JOB_RUNNING"),
      { status: 200, body: linesOf([billLine(1)]) },
    ]);
    renderScreen(<LinesScreen />);
    expect(await screen.findByTestId("lines-still-reading")).toBeInTheDocument();
    await act(async () => {
      jest.advanceTimersByTime(POLL_INTERVAL_MS);
    });
    jest.useRealTimers();
    await screen.findByTestId("lines-search");
    expect(cards()).toHaveLength(1);
  });

  it("shows the failure with Try again, which reads again", async () => {
    fake.on("GET /api/lines", [
      failWith(503, "STORE_UNAVAILABLE"),
      { status: 200, body: linesOf([billLine(1)]) },
    ]);
    renderScreen(<LinesScreen />);
    expect(await screen.findByTestId("lines-load-failed")).toHaveTextContent(
      TEXT["family.lines.loading-failed"],
    );
    fireEvent.click(screen.getByTestId("lines-try-again"));
    await screen.findByTestId("lines-search");
    expect(fake.sent("GET", "/api/lines")).toHaveLength(2);
  });

  it("goes to consent when the gate isn't passed", async () => {
    fake.on("GET /api/lines", failWith(403, "GATE_NOT_PASSED"));
    renderScreen(<LinesScreen />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/consent"));
  });

  it("shows markup in a line as text", async () => {
    await shown([billLine(1, { originalDescription: "<img src=x onerror=alert(1)>" })]);
    const asRead = screen.getByTestId("lines-as-read");
    expect(asRead).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(asRead.querySelector("img")).toBeNull();
  });
});
