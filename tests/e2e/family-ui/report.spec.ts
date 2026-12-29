// family-ui code generation Steps 33 and 34 (W16 to W18; BR7.1, BR7.2, BR7.7, BR7.10, BR7.11;
// S39): M6 and M7 end to end. The synthetic bill gives a real report from the server; the finding
// panel cases answer GET /report with a synthetic report holding findings (the synthetic bill
// gives none). Phone project only (playwright.config.ts PHONE_ONLY).
import { expect, test, type Page } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import { finding, fullReport } from "../../fixtures/synthetic/family-ui/reports";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };
const NO_STORE = { "Cache-Control": "no-store" };

async function answerReport(page: Page, body: unknown, status = 200) {
  await page.route(
    (url) => url.pathname === "/api/report",
    (route) => route.fulfill({ status, json: body, headers: NO_STORE }),
  );
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("the synthetic bill's report draws every part with the save action and the versions", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  for (const part of ["summary", "breakdown", "checks", "next-steps", "desk-summary"]) {
    await expect(page.getByTestId(`report-part-${part}`)).toHaveAttribute("data-state", "ready");
  }
  await expect(page.getByTestId("report-download-pdf")).toHaveText(
    TEXT["family.report.save-or-share"],
  );
  await expect(page.getByTestId("report-save-note")).toHaveText(TEXT["family.report.save-note"]);
  await expect(page.getByTestId("report-rule-version")).not.toBeEmpty();
  await expect(page.getByTestId("report-content-version")).not.toBeEmpty();
  // The desk summary opens full screen at its own address and closes back to the report.
  await page.getByTestId("report-desk-full-screen").click();
  await expect(page).toHaveURL(/\/report\/desk-summary$/);
  await expect(page.getByTestId("desk-heading")).toBeFocused();
  await page.getByTestId("desk-close").click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByTestId("report-desk-full-screen")).toBeFocused();
});

test("M7 on a phone: a finding opens full view, Back closes it and focus returns", async ({
  page,
}) => {
  await passStartScreen(page);
  await answerReport(page, fullReport({ findings: [finding(1), finding(2)] }));
  await page.goto("/report");
  const cards = page.getByTestId("report-finding");
  await expect(cards).toHaveCount(2);
  await cards.nth(1).click();
  await expect(page.getByTestId("finding-heading")).toHaveText("Synthetic finding 2");
  await expect(page.getByTestId("finding-heading")).toBeFocused();
  // The history entry the panel adds holds no finding ID.
  expect(await page.evaluate(() => JSON.stringify(window.history.state))).not.toContain("fnd_");
  await page.goBack();
  // The desktop side panel stays in the page, hidden below 1024 px; the phone's full view closes.
  await expect(page.getByTestId("finding-panel")).toBeHidden();
  await expect(page.getByTestId("report-content")).toBeVisible();
  await expect(cards.nth(1)).toBeFocused();
  await expect(page).toHaveURL(/\/report$/);
});

test("M7: 'Will ask' sends PUT …/mark and reads the report again; a failure puts it back", async ({
  page,
}) => {
  await passStartScreen(page);
  const report = fullReport({ findings: [finding(1)] });
  let reads = 0;
  await page.route(
    (url) => url.pathname === "/api/report",
    (route) => {
      reads += 1;
      return route.fulfill({ json: report, headers: NO_STORE });
    },
  );
  const marks: unknown[] = [];
  let fail = false;
  await page.route("**/api/findings/*/mark", (route) => {
    marks.push(route.request().postDataJSON());
    return fail
      ? route.fulfill({ status: 503, json: { code: "STORE_UNAVAILABLE", message: "synthetic" } })
      : route.fulfill({ status: 204, body: "" });
  });
  await page.goto("/report");
  await page.getByTestId("report-finding").click();
  await page.getByTestId("finding-mark-will-ask").check();
  await expect.poll(() => reads).toBe(2);
  expect(marks).toEqual([{ mark: "will-ask" }]);
  fail = true;
  await page.getByTestId("finding-mark-not-pursuing").check();
  await expect(page.getByTestId("finding-mark")).toContainText(TEXT["family.finding.save-failed"]);
  await expect(page.getByTestId("finding-mark-not-pursuing")).not.toBeChecked();
});

test("a 503 on GET /report shows Try again, which loads the report", async ({ page }) => {
  await passStartScreen(page);
  let first = true;
  await page.route(
    (url) => url.pathname === "/api/report",
    (route) => {
      if (first) {
        first = false;
        return route.fulfill({
          status: 503,
          json: { code: "STORE_UNAVAILABLE", message: "synthetic" },
          headers: NO_STORE,
        });
      }
      return route.fulfill({ json: fullReport(), headers: NO_STORE });
    },
  );
  await page.goto("/report");
  await expect(page.getByTestId("report-error")).toBeVisible();
  await page.getByTestId("report-try-again").click();
  await expect(page.getByTestId("report-content")).toBeVisible();
});

test("S39: /report with no bill sent goes to /upload", async ({ page }) => {
  await passStartScreen(page);
  await page.goto("/report");
  await expect(page).toHaveURL(/\/upload$/);
});

test("a waiting check offers 'Fix a line', which opens the held lines", async ({ page }) => {
  await passStartScreen(page);
  await answerReport(page, fullReport({ waiting: ["Room days against the stay"] }));
  await page.route("**/api/lines", (route) =>
    route.fulfill({ json: { lines: [], unreadLines: [], toConfirm: [] }, headers: NO_STORE }),
  );
  await page.goto("/report");
  await page.getByTestId("report-fix-waiting").click();
  await expect(page).toHaveURL(/\/report\/lines$/);
  await expect(page.getByTestId("lines-filter-needs-look")).toBeChecked();
});
