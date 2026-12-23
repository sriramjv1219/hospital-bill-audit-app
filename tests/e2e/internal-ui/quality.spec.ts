// The Group 2 quality flows against the production build (internal-ui code-generation Steps 26 and
// 27; W16, W17). Desktop only. Every bill and run is synthetic.
import { expect, test } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { pageCases } from "./helpers/pageCases";
import { adminPage, ownAddress, signIn, violations, watchViolations } from "./helpers/session";
import { checkRecord, runRecord, syntheticId, testBillRecord } from "./records";

const OPS = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-ops")!;

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

pageCases("quality");

test("ops imports a synthetic run from a file and sees it listed", async ({ page }) => {
  await signIn(page, OPS);
  const testBillId = await testBillRecord(page);
  await page.goto("/internal/quality/runs");
  const file = {
    schemaVersion: 1,
    runId: `run-e2e-${syntheticId("r").slice(2, 14)}`,
    ranAt: new Date(Date.now() - 60_000).toISOString(),
    readerName: "synthetic-reader",
    readerVersion: "1.0.0",
    promptOrModelVersion: "p1",
    ruleLibraryVersion: "1.2026-01-01",
    referenceDataVersions: { nppa: "2026-11" },
    serviceApproved: false,
    perBill: [{ testBillId, lineAccuracy: 0.97, format: "pdf" }],
    lineAccuracyPdf: 0.97,
    lineAccuracyPhoto: 0.91,
    perCheck: [],
    coverage: {
      byState: { kerala: 1 },
      byHospitalType: { private: 1 },
      byProcedure: { appendectomy: 1 },
      byFormat: { pdf: 1 },
      byCaptureQuality: { digital: 1 },
    },
  };
  await page.getByTestId("run-file").setInputFiles({
    name: "synthetic-run.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await page.getByRole("button", { name: "Import a run" }).click();
  await expect(page.getByTestId("action-done")).toContainText("Run imported.");
  await expect(page.getByTestId("run-list").getByTestId("data-table")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test("a file that is not JSON is refused before sending", async ({ page }) => {
  await signIn(page, OPS);
  await page.goto("/internal/quality/runs");
  await page.getByTestId("run-file").setInputFiles({
    name: "synthetic.json",
    mimeType: "application/json",
    buffer: Buffer.from("not json"),
  });
  await expect(page.getByText("This file is not JSON.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Import a run" })).toBeDisabled();
});

test("the promote page shows the check and the gate, and the promotions list loads", async ({
  page,
  browser,
  baseURL,
}) => {
  const maker = await adminPage(browser, baseURL);
  const checkId = await checkRecord(maker);
  await maker.context().close();
  await signIn(page, OPS);
  await page.goto(`/internal/quality/promote/${checkId}`);
  await expect(page.getByTestId("promote-check")).toBeVisible();
  await expect(
    page
      .getByTestId("gate-rows")
      .or(page.getByTestId("promote-no-run"))
      .or(page.getByTestId("promote-not-measured")),
  ).toBeVisible();
  await page.goto("/internal/quality/promotions");
  await expect(page.getByTestId("promotion-list")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

// ---------- Group 4 (code-generation Steps 41 to 43): run page, dashboard, exports ----------

test("S14: before any run each dashboard panel says No test run yet", async ({ page }) => {
  // Other specs on this server import runs, so "before any run" is the API's own no-run answer,
  // given by the test for the dashboard read only (the page, its policy and its chunks are real).
  await page.route("**/internal/api/dashboard", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store" },
      body: JSON.stringify({
        state: "no-run-yet",
        ratings: { state: "unavailable" },
        pendingPromotions: [],
      }),
    }),
  );
  await signIn(page, OPS);
  await page.goto("/internal/quality/dashboard");
  for (const panel of ["panel-reading", "panel-precision", "panel-missed", "panel-ratings"]) {
    await expect(page.getByTestId(panel).getByTestId("chart-nothing")).toHaveText(
      "No test run yet",
    );
  }
  expect(await violations(page)).toEqual([]);
});

test("a synthetic run's figures show on its page and the dashboard, chart and table alike", async ({
  page,
}) => {
  await signIn(page, OPS);
  const testBillId = await testBillRecord(page);
  const runId = await runRecord(page, testBillId);
  await page.goto(`/internal/quality/runs/${runId}`);
  const reading = page.getByTestId("run-reading");
  await expect(reading.getByRole("table")).toContainText("97.0%");
  await expect(reading.getByRole("table")).toContainText("91.0%");
  const chart = reading.getByTestId("figure-chart");
  await expect(chart.locator(".recharts-wrapper")).toBeVisible();
  await expect(chart.locator('[aria-hidden="true"] svg.recharts-surface').first()).toBeVisible();
  await expect(
    // Recharts' own portal groups carry tabindex="-1" (out of the Tab order); nothing else may.
    chart.locator(
      '[aria-hidden="true"] :is([tabindex]:not([tabindex="-1"]), a[href], button, input, select, textarea)',
    ),
  ).toHaveCount(0);
  await chart.focus();
  await expect(chart.locator('[data-slot="chart-tooltip"]')).toContainText("PDF bills");
  await expect(page.getByTestId("run-checks").getByTestId("chart-nothing")).toHaveText(
    "No check was measured in this run.",
  );
  await page.goto("/internal/quality/dashboard");
  await expect(page.getByTestId("dashboard-latest")).toBeVisible();
  await expect(page.getByTestId("panel-reading").getByRole("table")).toBeVisible();
  await expect(page.getByTestId("panel-missed").getByTestId("chart-nothing")).toHaveText(
    "Not measured yet: no test bill has a known error.",
  );
  expect(await violations(page)).toEqual([]);
});

test("under reduce motion the charts are drawn without animation", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await ownAddress(page);
  await signIn(page, OPS);
  const runId = await runRecord(page, await testBillRecord(page));
  await page.goto(`/internal/quality/runs/${runId}`);
  await expect(page.getByTestId("run-reading").getByTestId("figure-chart")).toHaveAttribute(
    "data-animated",
    "false",
  );
  await context.close();
});

test("an export of a synthetic bill is refused by the API and an unknown export is not yours", async ({
  page,
}) => {
  await signIn(page, OPS);
  await page.goto("/internal/quality/exports");
  const ids = page.getByTestId("export-bill-ids");
  await ids.fill("not-an-id");
  await expect(page.getByTestId("export-start-panel")).toContainText(
    "Line 1 is not a test bill ID.",
  );
  const bill = syntheticId("tbl");
  const start = async () => {
    await ids.fill(bill);
    await page
      .getByTestId("export-start-panel")
      .getByRole("button", { name: "Start an export" })
      .click();
  };
  await start();
  const prompt = page.getByRole("button", { name: "Confirm it's you" });
  const summary = page.getByTestId("export-start-panel").getByTestId("error-summary");
  await expect(prompt.or(summary).first()).toBeVisible();
  if (await prompt.isVisible()) {
    await prompt.click();
    await page.waitForURL("**/internal/quality/exports");
    await start();
  }
  // No residency decision is in force end to end, so the API refuses before any bill is read.
  await expect(summary).toContainText(
    "Real bills cannot be added until the data-residency decision has been recorded.",
  );
  await page.getByTestId("export-open-id").fill(syntheticId("exp"));
  await page.getByRole("button", { name: "Open the export" }).click();
  await expect(page.getByTestId("export-state")).toContainText(
    "This export isn't yours or doesn't exist.",
  );
  expect(await violations(page)).toEqual([]);
});
