// Automated accessibility check (WCAG 2.2 AA rules) on the four skeleton screens
// (NFR12.1, TS-7). The progress screen is held in its running state by answering
// /api/progress with a made-up running job, so the scan sees it before it moves on.
import { readFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { passStartScreen, READABLE_FIXTURE, uploadAndCheck } from "./helpers";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function expectNoViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test("the start, upload, progress and report screens have no WCAG 2.2 AA violations", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("start-continue")).toBeEnabled();
  await page.getByTestId("start-continue").click(); // show the validation messages too
  await expect(page.getByTestId("start-errors")).toBeVisible();
  await expectNoViolations(page);

  await passStartScreen(page);
  await expectNoViolations(page);

  await page.route("**/api/progress", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store" },
      body: JSON.stringify({
        jobState: "running",
        steps: [
          { step: "read", state: "done" },
          { step: "bill-model", state: "running" },
          { step: "checks", state: "pending" },
          { step: "findings", state: "pending" },
          { step: "report", state: "pending" },
        ],
        reportReady: false,
        tooLong: false,
        firstLookReady: false,
        failedPages: 1,
      }),
    }),
  );
  await page.goto("/progress");
  await expect(page.getByTestId("progress-step-bill-model-state")).toHaveText("In progress");
  await expectNoViolations(page);
  await page.unroute("**/api/progress");

  await page.goto("/upload");
  await uploadAndCheck(page, READABLE_FIXTURE);
  await expectNoViolations(page);

  await page.getByTestId("report-discard").click();
  await expect(page.getByTestId("report-ended")).toBeVisible();
  await expectNoViolations(page);
});

test("the report screen with every part, findings and a still-checking part has no violations", async ({
  page,
}) => {
  // A synthetic report content with a finding, the ladder and the next-time tips, and one part
  // still checking, so the scan sees every kind of part the screen draws (findings-report Step 22).
  const report = JSON.parse(
    await readFile(
      path.resolve(
        __dirname,
        "../../fixtures/synthetic/findings-report/report-content-markup.json",
      ),
      "utf8",
    ),
  );
  report.billingDeskSummary = { ...report.billingDeskSummary, state: "still-checking" };
  await page.route("**/api/report", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store" },
      body: JSON.stringify(report),
    }),
  );
  await page.goto("/report");
  await expect(page.getByTestId("report-part-findings")).toBeVisible();
  await expect(page.getByTestId("report-part-desk-summary")).toHaveAttribute(
    "data-state",
    "still-checking",
  );
  await expectNoViolations(page);
});
