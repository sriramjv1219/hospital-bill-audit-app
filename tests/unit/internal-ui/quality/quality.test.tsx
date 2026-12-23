/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 26 and 27 (W16, W17; I3; S10, S11; BR5.1): the runs list and
// import, the promotions list, and the promote page with its three gate rows. Synthetic data only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { PROMOTE_ACTION, PromotePage } from "@/units/internal-ui/quality/PromotePage";
import { PromotionListPage } from "@/units/internal-ui/quality/PromotionListPage";
import {
  atLeast,
  disabledReasons,
  figuresOf,
  gateRows,
  percent,
  precisionTarget,
  promotionsOf,
  runsOf,
  shortfallLines,
} from "@/units/internal-ui/quality/quality";
import {
  detailLines,
  MAX_RUN_FILE_BYTES,
  readRunFile,
  RunListPage,
} from "@/units/internal-ui/quality/RunListPage";
import { thresholdText } from "@/units/internal-ui/quality/ThresholdRow";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { fakeClient, OPS_ID, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

const RUN = "acr_AAAAAAAAAAAAAAAAAAAAAA";
const RUN2 = "acr_BBBBBBBBBBBBBBBBBBBBBB";
const PROMOTION = "prm_AAAAAAAAAAAAAAAAAAAAAA";
const PAGE = "/internal/quality/promote/chk_los-01";
const run = (over: Record<string, unknown> = {}) => ({
  accuracyRunId: RUN,
  runId: "synthetic-run-1",
  ranAt: "2026-11-07T10:00:00.000Z",
  ruleLibraryVersion: "v1",
  serviceApproved: true,
  bills: 50,
  realBills: 12,
  lineAccuracyPdf: 0.962,
  lineAccuracyPhoto: 0.91,
  checksMeasured: 3,
  importedBy: OPS_ID,
  importedAt: "2026-11-07T11:00:00.000Z",
  withdrawnSince: 0,
  ...over,
});
const detail = (
  figures: { billsWithError: number; billsWithout: number; precision: number },
  over = {},
) => ({
  ...run(over),
  perCheck: [{ checkId: "chk_los-01", missedIssueRate: 0.1, ...figures }],
});
const check = (over: Record<string, unknown> = {}) => ({
  itemType: "check",
  itemKey: "chk_los-01",
  revision: 1,
  ended: false,
  owner: OPS_ID,
  reviewDate: "2027-01-01",
  effectiveFrom: "2026-01-01",
  libraryVersion: "v1",
  checkClass: "likely-error",
  value: { name: "Room days vs stay", family: "los", state: "shadow" },
  ...over,
});
const promotion = (over: Record<string, unknown> = {}) => ({
  promotionId: PROMOTION,
  checkId: "chk_los-01",
  accuracyRunId: RUN,
  ruleLibraryVersion: "v1",
  realBillsInRun: 12,
  checkClass: "likely-error",
  target: 0.9,
  billsWithError: 12,
  billsWithout: 34,
  measuredPrecision: 0.917,
  state: "applied",
  promotedBy: OPS_ID,
  requestedAt: "2026-11-08T10:00:00.000Z",
  withdrawnSince: 1,
  ...over,
});

describe("quality helpers", () => {
  it("sets the precision target by class and compares at the boundary exactly", () => {
    expect(precisionTarget("likely-error")).toBe(0.9);
    expect(precisionTarget("worth-asking")).toBe(0.75);
    expect(precisionTarget("no-class")).toBe(0.9);
    expect(atLeast(0.9, 0.9)).toBe(true);
    expect(atLeast(0.3 * 3, 0.9)).toBe(true);
    expect(atLeast(0.8999, 0.9)).toBe(false);
    expect(percent(0.9166)).toBe("91.7%");
  });

  it.each([
    [10, 30, 0.9, true, true, true],
    [9, 30, 0.9, false, true, true],
    [10, 29, 0.9, true, false, true],
    [10, 30, 0.8999, true, true, false],
  ])("gates %i / %i / %f", (withError, without, precision, a, b, c) => {
    const rows = gateRows(
      { checkId: "chk_x", billsWithError: withError, billsWithout: without, precision },
      "likely-error",
    );
    expect([rows.withError.pass, rows.without.pass, rows.precision.pass]).toEqual([a, b, c]);
    expect(rows.allPass).toBe(a && b && c);
  });

  it("uses 75% for Worth asking and words the disabled reason", () => {
    const rows = gateRows(
      { checkId: "c", billsWithError: 9, billsWithout: 30, precision: 0.75 },
      "worth-asking",
    );
    expect(rows.precision.pass).toBe(true);
    expect(disabledReasons(rows)).toBe(
      "Make live is not available: fewer than 10 bills with the error.",
    );
    expect(
      disabledReasons(
        gateRows({ checkId: "c", billsWithError: 10, billsWithout: 30, precision: 1 }, "x"),
      ),
    ).toBeUndefined();
  });

  it("writes ✓ and ✗ rows in text", () => {
    expect(thresholdText("12", "10", true)).toBe("✓ 12 (needs 10)");
    expect(thresholdText("9", "10", false)).toBe("✗ 9 (needs 10)");
  });

  it("reads runs newest first, figures, promotions and shortfalls", () => {
    expect(
      runsOf({
        runs: [
          run(),
          run({ accuracyRunId: RUN2, ranAt: "2026-12-01T00:00:00.000Z" }),
          { accuracyRunId: "bad id" },
        ],
      }).map((r) => r.accuracyRunId),
    ).toEqual([RUN2, RUN]);
    expect(runsOf(null)).toEqual([]);
    expect(
      figuresOf(detail({ billsWithError: 1, billsWithout: 2, precision: 0.5 }), "chk_los-01"),
    ).toMatchObject({ billsWithError: 1 });
    expect(
      figuresOf(detail({ billsWithError: 1, billsWithout: 2, precision: 0.5 }), "chk_other"),
    ).toBeUndefined();
    expect(figuresOf({}, "x")).toBeUndefined();
    expect(
      promotionsOf({ promotions: [promotion(), promotion({ promotionId: "bad" })] }),
    ).toHaveLength(1);
    expect(
      shortfallLines({
        shortfalls: [
          { kind: "bills-with-error", measured: 9, required: 10 },
          { kind: "precision", measured: 0.85, required: 0.9 },
          { kind: "newer-run-exists" },
          { kind: "<script>" },
        ],
      }),
    ).toEqual([
      "bills with the error: 9 (needs 10)",
      "precision: 85.0% (needs 90.0%)",
      "a newer run measured this check",
    ]);
    expect(shortfallLines(undefined)).toEqual([]);
  });
});

describe("PromotePage", () => {
  const client = (
    figures: { billsWithError: number; billsWithout: number; precision: number },
    promote?: () => ReturnType<typeof ready> | ReturnType<typeof refused>,
    checkOver = {},
  ) =>
    fakeClient({
      "GET /rules/checks": () => ready({ rows: [check(checkOver)] }),
      "GET /accuracy-runs": () =>
        ready({
          runs: [
            run({ withdrawnSince: 1 }),
            run({ accuracyRunId: RUN2, ranAt: "2026-10-01T00:00:00.000Z" }),
            run({ accuracyRunId: "acr_CCCCCCCCCCCCCCCCCCCCCC", checksMeasured: 0 }),
          ],
        }),
      "GET /accuracy-runs/{runId}": (o) =>
        o.params?.runId === RUN2
          ? ready({ ...run({ accuracyRunId: RUN2 }), perCheck: [] })
          : ready(detail(figures)),
      ...(promote ? { [PROMOTE_ACTION]: promote } : {}),
    });

  it("S10: 10 / 30 / 90.0% pass and Make live is enabled; it makes the check live", async () => {
    const fake = client({ billsWithError: 10, billsWithout: 30, precision: 0.9 }, () =>
      ready(promotion(), 201),
    );
    render(
      <PromotePage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />,
    );
    const rows = await screen.findByTestId("gate-rows");
    expect(rows).toHaveTextContent("✓ 10 (needs 10)");
    expect(rows).toHaveTextContent("✓ 30 (needs 30)");
    expect(rows).toHaveTextContent("✓ 90.0% (needs 90%)");
    expect(screen.getByTestId("promote-check")).toHaveTextContent(
      "LOS-01 Room days vs stay · class: Likely error · now: shadow",
    );
    expect(screen.getByTestId("promote-withdrawn")).toHaveTextContent(
      "1 bills since withdrawn (counts kept)",
    );
    const button = screen.getByRole("button", { name: "Make live" });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(await screen.findByTestId("action-done")).toHaveTextContent(
      `LOS-01 is live. Promotion record ${PROMOTION}.`,
    );
    expect(fake.callsOf(PROMOTE_ACTION)[0]!.body).toEqual({
      checkId: "chk_los-01",
      accuracyRunId: RUN,
    });
  });

  it("S11: 9 bills with the error shows ✗ 9 (needs 10) and disables Make live with the reason", async () => {
    const fake = client({ billsWithError: 9, billsWithout: 30, precision: 0.95 });
    render(
      <PromotePage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />,
    );
    expect(await screen.findByTestId("gate-rows")).toHaveTextContent("✗ 9 (needs 10)");
    expect(screen.getByRole("button", { name: "Make live" })).toBeDisabled();
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      "Make live is not available: fewer than 10 bills with the error.",
    );
  });

  it("shows the API's shortfalls on PROMOTION_GATE_FAILED", async () => {
    const fake = client({ billsWithError: 10, billsWithout: 30, precision: 0.9 }, () =>
      refused({
        status: 409,
        code: "PROMOTION_GATE_FAILED",
        details: { shortfalls: [{ kind: "library-changed-since-run" }] },
      }),
    );
    render(
      <PromotePage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Make live" }));
    expect(await screen.findByTestId("promote-shortfalls")).toHaveTextContent(
      "the rule library changed after this run",
    );
  });

  it("asks for a step-up and keeps nothing", async () => {
    const navigate = jest.fn();
    const fake = client({ billsWithError: 10, billsWithout: 30, precision: 0.9 }, () =>
      refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" }),
    );
    render(
      <PromotePage
        checkId="chk_los-01"
        pagePath={PAGE}
        roles={["ops"]}
        client={fake.client}
        navigate={navigate}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Make live" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm it's you" }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(PAGE));
    const kept = JSON.parse(window.sessionStorage.getItem(`hbc-stepup:${PAGE}`) ?? "{}") as {
      fields?: object;
    };
    expect(kept.fields).toEqual({});
  });

  it("shows a domain admin the rows without Make live", async () => {
    const fake = client({ billsWithError: 10, billsWithout: 30, precision: 0.9 });
    render(
      <PromotePage
        checkId="chk_los-01"
        pagePath={PAGE}
        roles={["domain-admin"]}
        client={fake.client}
      />,
    );
    await screen.findByTestId("gate-rows");
    expect(screen.queryByRole("button", { name: "Make live" })).toBeNull();
    expect(screen.getByTestId("promote-not-ops")).toBeInTheDocument();
  });

  it("disables Make live for a live check, and lets another measured run be chosen", async () => {
    const fake = client({ billsWithError: 10, billsWithout: 30, precision: 0.9 }, undefined, {
      value: { name: "Room days vs stay", family: "los", state: "live" },
    });
    render(
      <PromotePage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />,
    );
    await screen.findByTestId("gate-rows");
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent("already live");
    const picker = screen.getByLabelText("Accuracy run");
    expect(within(picker).getAllByRole("option")).toHaveLength(2);
    fireEvent.change(picker, { target: { value: RUN2 } });
    expect(await screen.findByTestId("promote-not-measured")).toBeInTheDocument();
  });

  it("says when no run measured checks, or the check is missing", async () => {
    const none = fakeClient({
      "GET /rules/checks": () => ready({ rows: [check()] }),
      "GET /accuracy-runs": () => ready({ runs: [] }),
    });
    const { unmount } = render(
      <PromotePage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={none.client} />,
    );
    expect(await screen.findByTestId("promote-no-run")).toBeInTheDocument();
    unmount();
    const missing = fakeClient({
      "GET /rules/checks": () => ready({ rows: [] }),
      "GET /accuracy-runs": () => ready({ runs: [] }),
    });
    render(
      <PromotePage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={missing.client} />,
    );
    expect(await screen.findByTestId("check-missing")).toBeInTheDocument();
  });
});

describe("PromotionListPage", () => {
  it("lists records newest first and reads a pending one again", async () => {
    const fake = fakeClient({
      "GET /promotions": () =>
        ready({
          promotions: [
            promotion(),
            promotion({
              promotionId: "prm_BBBBBBBBBBBBBBBBBBBBBB",
              state: "pending",
              requestedAt: "2026-12-01T00:00:00.000Z",
            }),
          ],
        }),
      "GET /promotions/{promotionId}": () =>
        ready(promotion({ promotionId: "prm_BBBBBBBBBBBBBBBBBBBBBB", state: "failed" })),
    });
    render(<PromotionListPage client={fake.client} />);
    expect(
      await screen.findAllByText(`${RUN} · 1 bills since withdrawn (counts kept)`),
    ).toHaveLength(2);
    expect(screen.getAllByText("91.7% (needs 90.0%)")).toHaveLength(2);
    const rows = screen.getAllByRole("row");
    expect(within(rows[1]!).getByText(/Being settled|Failed/)).toBeInTheDocument();
    await waitFor(() => expect(fake.callsOf("GET /promotions/{promotionId}")).toHaveLength(1));
    expect(fake.callsOf("GET /promotions/{promotionId}")[0]!.params).toEqual({
      promotionId: "prm_BBBBBBBBBBBBBBBBBBBBBB",
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("state-badge").map((b) => b.textContent)).toContain("Failed"),
    );
  });

  it("keeps Being settled while the record is still pending", async () => {
    const fake = fakeClient({
      "GET /promotions": () => ready({ promotions: [promotion({ state: "pending" })] }),
      "GET /promotions/{promotionId}": () => ready(promotion({ state: "pending" })),
    });
    render(<PromotionListPage client={fake.client} />);
    expect(await screen.findByTestId("promotion-pending")).toHaveTextContent("Being settled");
  });
});

describe("RunListPage", () => {
  const file = (text: string, size = text.length) =>
    ({ size, text: async () => text }) as unknown as File;

  it("reads a result file: size first, then JSON", async () => {
    expect(await readRunFile(file("{}", MAX_RUN_FILE_BYTES + 1))).toEqual({
      ok: false,
      text: "This file is over 4 MB.",
    });
    expect(await readRunFile(file("not json"))).toEqual({
      ok: false,
      text: "This file is not JSON. Choose the runner's result file.",
    });
    expect(await readRunFile(file('{"schemaVersion":1}'))).toEqual({
      ok: true,
      body: { schemaVersion: 1 },
    });
  });

  it("keeps only bounded details", () => {
    expect(
      detailLines({ field: "runId", count: 3, long: "x".repeat(200), nested: { a: 1 } }),
    ).toEqual(["field: runId", "count: 3"]);
    expect(detailLines(undefined)).toEqual([]);
  });

  it("lists runs and imports a file for ops", async () => {
    const fake = fakeClient({
      "GET /accuracy-runs": (_o, n) => ready({ runs: n === 1 ? [] : [run({ withdrawnSince: 2 })] }),
      "POST /accuracy-runs": () => ready(run(), 201),
    });
    render(<RunListPage roles={["ops"]} client={fake.client} />);
    expect(await screen.findByTestId("runs-none")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import a run" })).toBeDisabled();
    fireEvent.change(screen.getByTestId("run-file"), {
      target: { files: [file('{"schemaVersion":1,"runId":"synthetic-run-1"}')] },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Import a run" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Import a run" }));
    expect(await screen.findByTestId("action-done")).toHaveTextContent("Run imported.");
    expect(fake.callsOf("POST /accuracy-runs")[0]!.body).toEqual({
      schemaVersion: 1,
      runId: "synthetic-run-1",
    });
    expect(await screen.findByText("2 bills since withdrawn (counts kept)")).toBeInTheDocument();
    expect(screen.getByText("96.2%")).toBeInTheDocument();
  });

  it("shows a refusal with its catalogue text and details", async () => {
    const fake = fakeClient({
      "GET /accuracy-runs": () => ready({ runs: [] }),
      "POST /accuracy-runs": () =>
        refused({ status: 422, code: "UNLISTED_FIELD", details: { field: "extra" } }),
    });
    render(<RunListPage roles={["ops"]} client={fake.client} />);
    await screen.findByTestId("runs-none");
    fireEvent.change(screen.getByTestId("run-file"), { target: { files: [file("{}")] } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Import a run" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Import a run" }));
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(
      "This file has a field we do not accept.",
    );
    expect(screen.getByTestId("run-import-details")).toHaveTextContent("field: extra");
  });

  it("shows a domain admin the list without the import", async () => {
    const fake = fakeClient({ "GET /accuracy-runs": () => ready({ runs: [run()] }) });
    render(<RunListPage roles={["domain-admin"]} client={fake.client} />);
    await screen.findByText("Yes");
    expect(screen.queryByTestId("run-import")).toBeNull();
  });

  it("refuses a picked file that is not JSON and clears a removed one", async () => {
    const fake = fakeClient({ "GET /accuracy-runs": () => ready({ runs: [] }) });
    render(<RunListPage roles={["ops"]} client={fake.client} />);
    await screen.findByTestId("runs-none");
    fireEvent.change(screen.getByTestId("run-file"), { target: { files: [file("nope")] } });
    expect(
      await screen.findByText("This file is not JSON. Choose the runner's result file."),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("run-file"), { target: { files: [] } });
    expect(await screen.findByText("Choose a result file first.")).toBeInTheDocument();
  });
});
