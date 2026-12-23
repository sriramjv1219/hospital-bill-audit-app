// The Group 2 quality flows against the production build (internal-ui code-generation Steps 26 and
// 27; W16, W17). Desktop only. Every bill and run is synthetic.
import { expect, test } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { adminPage, ownAddress, signIn, violations, watchViolations } from "./helpers/session";
import { checkRecord, syntheticId, testBillRecord } from "./records";

const OPS = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-ops")!;

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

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
