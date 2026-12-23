/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 31, 38 and 39 (CN-IU7; S9; W14, W15): the test-bill rows, the
// bill list with its server-side filters, the labelling queue's one call, the quarantine list
// (dates only) and the coverage report. Synthetic rows only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  billLinks,
  billPath,
  billRowsOf,
  coverageLine,
  isReal,
  pagesOf,
  redactionPath,
  sourceText,
  takesPages,
  toBillRow,
  toCoverage,
} from "@/units/internal-ui/testset/bills";
import { CoveragePage, coverageReportOf } from "@/units/internal-ui/testset/CoveragePage";
import { LabellingQueuePage, QUEUE_QUERY } from "@/units/internal-ui/testset/LabellingQueuePage";
import { QuarantineListPage, quarantineRowsOf } from "@/units/internal-ui/testset/QuarantinePages";
import {
  billQuery,
  stateText,
  TestBillListPage,
} from "@/units/internal-ui/testset/TestBillListPage";
import { t, tf } from "@/text/catalogue";
import { fakeClient, ready, refused } from "../fakeClient";
import { COVERAGE } from "./samples";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    prefetch,
  }: {
    href: string;
    children: ReactNode;
    prefetch?: boolean;
  }) => (
    <a href={href} data-prefetch={String(prefetch)}>
      {children}
    </a>
  ),
}));

const bill = (n: number, over: Record<string, unknown> = {}) => ({
  testBillId: `tbl_${String(n).padStart(22, "A")}`,
  source: "synthetic",
  state: "in-set",
  coverage: COVERAGE,
  registeredAt: "2026-12-01T10:00:00Z",
  ...over,
});

describe("bill rows", () => {
  it("reads a row field by field and skips malformed rows", () => {
    expect(toBillRow(bill(1, { pages: [3, 1, 1, 99] }))).toMatchObject({ pages: [1, 3] });
    expect(toBillRow(bill(1, { testBillId: "tbl_short" }))).toBeUndefined();
    expect(toBillRow(bill(1, { source: "public-post" }))).toBeUndefined();
    expect(toBillRow(bill(1, { state: "lost" }))).toBeUndefined();
    expect(
      toBillRow(bill(1, { coverage: { ...COVERAGE, indianState: "Kerala" } })),
    ).toBeUndefined();
    expect(toBillRow(bill(1, { registeredAt: 5 }))).toBeUndefined();
    expect(toBillRow(null)).toBeUndefined();
    expect(billRowsOf({ rows: [bill(1), { nope: 1 }] })).toHaveLength(1);
    expect(billRowsOf({})).toEqual([]);
    expect(pagesOf("x")).toEqual([]);
  });

  it("keeps the labelling status only when both flags are booleans", () => {
    expect(
      toBillRow(bill(1, { labelling: { ownSubmitted: false, otherSubmitted: true } }))!.labelling,
    ).toEqual({
      ownSubmitted: false,
      otherSubmitted: true,
    });
    expect(toBillRow(bill(1, { labelling: { ownSubmitted: "no" } }))!.labelling).toBeUndefined();
  });

  it("checks every coverage attribute", () => {
    expect(toCoverage(COVERAGE)).toEqual(COVERAGE);
    for (const [k, v] of [
      ["billType", "loose"],
      ["documentFormat", "fax"],
      ["captureQuality", "blurry"],
      ["hasDischargeSummary", "yes"],
    ]) {
      expect(toCoverage({ ...COVERAGE, [k!]: v })).toBeUndefined();
    }
  });

  it("words sources, states and coverage", () => {
    expect(sourceText("consented")).toBe(t("internal.source.consented"));
    expect(sourceText("other")).toBe("other");
    expect(stateText("in-set")).toBe(t("internal.state.in-set"));
    expect(stateText("odd")).toBe("odd");
    expect(coverageLine(toCoverage(COVERAGE)!)).toContain("kerala");
    expect(coverageLine(toCoverage({ ...COVERAGE, hasDischargeSummary: false })!)).toContain(
      t("internal.no"),
    );
  });

  it("knows which bills take pages and which are real", () => {
    expect(takesPages({ source: "consented", state: "awaiting-check" })).toBe(true);
    expect(takesPages({ source: "beta", state: "awaiting-redaction" })).toBe(true);
    expect(takesPages({ source: "synthetic", state: "in-set" })).toBe(false);
    expect(takesPages({ source: "consented", state: "in-set" })).toBe(false);
    expect(isReal({ source: "beta" })).toBe(true);
    expect(isReal({ source: "synthetic" })).toBe(false);
  });

  it("links a bill's pages as its state and the roles allow", () => {
    const row = (over: Record<string, unknown>) => toBillRow(bill(1, over))!;
    const id = row({}).testBillId;
    const hrefs = (r: ReturnType<typeof row>, roles: ("ops" | "domain-admin")[]) =>
      billLinks(r, roles).map((l) => l.href);
    expect(hrefs(row({ source: "consented" }), ["domain-admin"])).toEqual([
      billPath(id, "label"),
      billPath(id, "reconcile"),
    ]);
    expect(hrefs(row({ source: "synthetic" }), ["ops"])).toEqual([billPath(id, "withdraw")]);
    expect(
      hrefs(row({ source: "consented", state: "awaiting-check", pages: [1] }), ["ops"]),
    ).toEqual([billPath(id, "identifier-check"), billPath(id, "withdraw")]);
    expect(hrefs(row({ source: "consented", state: "awaiting-check" }), ["domain-admin"])).toEqual(
      [],
    );
    expect(hrefs(row({ source: "beta", state: "awaiting-redaction" }), ["ops"])).toEqual([
      redactionPath(id),
      billPath(id, "withdraw"),
    ]);
    expect(hrefs(row({ state: "withdrawn" }), ["ops"])).toEqual([]);
    expect(() => billPath("../x")).toThrow();
    expect(() => redactionPath("x")).toThrow();
  });
});

describe("TestBillListPage", () => {
  it("lists bills with source, state and coverage and links each, never prefetched", async () => {
    const fake = fakeClient({
      "GET /test-bills": () => ready({ rows: [bill(1), bill(2, { source: "consented" })] }),
    });
    render(<TestBillListPage canAdd client={fake.client} />);
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    const link = within(table).getByRole("link", { name: bill(1).testBillId });
    expect(link).toHaveAttribute("data-prefetch", "false");
    expect(screen.getByRole("link", { name: t("internal.bills.add") })).toBeInTheDocument();
    expect(fake.callsOf("GET /test-bills")[0]!.query).toEqual({ limit: 200 });
  });

  it("sends the filters to the server as query fields", async () => {
    const fake = fakeClient({ "GET /test-bills": () => ready({ rows: [] }) });
    render(<TestBillListPage canAdd={false} client={fake.client} />);
    expect(await screen.findByTestId("test-bill-list-empty")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t("internal.field.state")), {
      target: { value: "in-set" },
    });
    fireEvent.change(screen.getByLabelText(t("internal.bills.source")), {
      target: { value: "beta" },
    });
    await waitFor(() =>
      expect(fake.callsOf("GET /test-bills").at(-1)!.query).toEqual({
        state: "in-set",
        source: "beta",
        limit: 200,
      }),
    );
    expect(screen.queryByRole("link", { name: t("internal.bills.add") })).not.toBeInTheDocument();
    expect(billQuery("nope", "")).toEqual({ state: undefined, source: undefined });
  });

  it("reads the next 200 with Show more", async () => {
    const fake = fakeClient({
      "GET /test-bills": (o) =>
        o.query?.after
          ? ready({ rows: [bill(3)] })
          : ready({ rows: [bill(1)], next: bill(1).testBillId }),
    });
    render(<TestBillListPage canAdd client={fake.client} />);
    fireEvent.click(await screen.findByRole("button", { name: t("internal.table.more") }));
    expect(await screen.findByRole("link", { name: bill(3).testBillId })).toBeInTheDocument();
  });

  it("shows a failed read with Try again", async () => {
    const fake = fakeClient({
      "GET /test-bills": () =>
        refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }),
    });
    render(<TestBillListPage canAdd client={fake.client} />);
    expect(await screen.findByTestId("load-state-failed")).toBeInTheDocument();
  });
});

describe("LabellingQueuePage", () => {
  it("makes one call with the queue's filters and shows Other label in yes or no only", async () => {
    const fake = fakeClient({
      "GET /test-bills": () =>
        ready({
          rows: [
            bill(1, {
              source: "consented",
              labelling: { ownSubmitted: false, otherSubmitted: true },
            }),
            bill(2, { source: "beta", labelling: { ownSubmitted: false, otherSubmitted: false } }),
          ],
        }),
    });
    render(<LabellingQueuePage client={fake.client} />);
    const table = await screen.findByRole("table");
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.options.query).toEqual({ ...QUEUE_QUERY, limit: 200 });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[0]!).getByText(t("internal.yes"))).toBeInTheDocument();
    expect(within(rows[1]!).getByText(t("internal.no"))).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("link", { name: t("internal.bill.label") })).toHaveAttribute(
      "href",
      billPath(bill(1).testBillId, "label"),
    );
  });

  it("says when nothing waits", async () => {
    const fake = fakeClient({ "GET /test-bills": () => ready({ rows: [] }) });
    render(<LabellingQueuePage client={fake.client} />);
    expect(await screen.findByTestId("labelling-queue-empty")).toHaveTextContent(
      t("internal.queue.none"),
    );
  });
});

describe("QuarantineListPage", () => {
  const original = {
    testBillId: bill(5).testBillId,
    fileFormat: "pdf",
    pageCount: 3,
    storedAt: "2026-12-20T08:00:00Z",
    deleteBy: "2026-12-27T08:00:00Z",
  };

  it("lists IDs and dates only, linking each to its redaction page", async () => {
    const fake = fakeClient({ "GET /quarantine": () => ready({ bills: [original] }) });
    render(<QuarantineListPage client={fake.client} />);
    const table = await screen.findByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual([
      t("internal.bills.bill"),
      t("internal.quarantine.arrived"),
      t("internal.quarantine.delete-by"),
    ]);
    expect(within(table).getByRole("link")).toHaveAttribute(
      "href",
      redactionPath(original.testBillId),
    );
    expect(table).not.toHaveTextContent("pdf");
  });

  it("reads rows field by field, and says when none waits", async () => {
    expect(
      quarantineRowsOf({ bills: [original, { ...original, pageCount: 99 }, {}] }),
    ).toHaveLength(1);
    expect(quarantineRowsOf(null)).toEqual([]);
    const fake = fakeClient({ "GET /quarantine": () => ready({ bills: [] }) });
    render(<QuarantineListPage client={fake.client} />);
    expect(await screen.findByTestId("quarantine-empty")).toBeInTheDocument();
  });
});

describe("CoveragePage", () => {
  const report = {
    inSet: 120,
    floor: 300,
    ceiling: 500,
    byLabel: {
      indianState: { kerala: 70, "tamil-nadu": 50 },
      hasDischargeSummary: { yes: 100, no: 20 },
    },
  };

  it("shows the total against the target, the shortfall and a table per breakdown", async () => {
    const fake = fakeClient({ "GET /test-bills/coverage": () => ready(report) });
    render(<CoveragePage client={fake.client} />);
    expect(await screen.findByTestId("coverage-total")).toHaveTextContent(
      tf("internal.coverage.total", { count: 120, floor: 300, ceiling: 500 }),
    );
    expect(screen.getByTestId("coverage-short")).toHaveTextContent("180");
    expect(screen.getAllByRole("table")).toHaveLength(2);
    expect(screen.getByText(t("internal.add.indian-state"))).toBeInTheDocument();
    expect(
      screen.getByRole("progressbar", { name: t("internal.coverage.target") }),
    ).toHaveAttribute("value", "120");
  });

  it("reads the report field by field, largest counts first", () => {
    const view = coverageReportOf({ inSet: -1, byLabel: { x: { a: 1, b: 3, c: "x" } } });
    expect(view.inSet).toBe(0);
    expect(view.floor).toBe(300);
    expect(view.byLabel[0]!.counts).toEqual([
      ["b", 3],
      ["a", 1],
      ["c", 0],
    ]);
  });

  it("says when no bill is in the set and hides the shortfall at the target", async () => {
    const fake = fakeClient({
      "GET /test-bills/coverage": () => ready({ ...report, inSet: 300, byLabel: {} }),
    });
    render(<CoveragePage client={fake.client} />);
    expect(await screen.findByTestId("coverage-none")).toBeInTheDocument();
    expect(screen.queryByTestId("coverage-short")).not.toBeInTheDocument();
  });
});
