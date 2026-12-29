// family-ui code generation Step 29 (W14; BR6.1, BR6.2, BR6.9; AC3.4.3; S15a, S30, S32): M5 end to
// end with the synthetic bill. The held line is answered by the test (the synthetic bill holds
// none), so the screen's calls and the case submission are checked against the real server.
import { expect, test, type Page } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

const HELD = {
  lines: [
    {
      lineId: "lin_synthetic_1",
      sourcePage: 1,
      originalDescription: "Room rent (made up)",
      category: "room",
      netAmount: { value: "4000.00", confidence: 0.4, confirmed: false },
      confirmed: false,
      toConfirm: true,
      correctedByUser: false,
      heldBy: [{ field: "netAmount", needsValue: false }],
    },
  ],
  unreadLines: [],
  toConfirm: ["lin_synthetic_1"],
};

async function holdLines(page: Page, body: unknown, status = 200) {
  await page.route("**/api/lines", (route) =>
    route.fulfill({ status, json: body, headers: { "Cache-Control": "no-store" } }),
  );
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("S30: while the bill is being read M5 says so", async ({ page }) => {
  await passStartScreen(page);
  await holdLines(page, { code: "JOB_RUNNING", message: "synthetic" }, 409);
  await page.goto("/confirm");
  await expect(page.getByTestId("confirm-still-reading")).toHaveText(
    TEXT["family.confirm.still-reading"],
  );
});

test("S15a: 'This is right' sends one PATCH with the amount in paise", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await holdLines(page, HELD);
  const patches: unknown[] = [];
  await page.route("**/api/lines/lin_synthetic_1", (route) => {
    patches.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, body: "" });
  });
  await page.goto("/confirm");
  await page.getByTestId("confirm-line-right").click();
  await expect(page.getByTestId("confirm-line-confirmed")).toBeVisible();
  expect(patches).toEqual([{ field: "netAmount", newValue: "400000" }]);
});

test("S32: 'Continue anyway' with one line left reaches the report and never /confirm again", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await holdLines(page, HELD);
  await page.goto("/confirm");
  await expect(page.getByTestId("confirm-field-hospitalName")).toBeVisible();
  const submitted = page.waitForResponse(
    (r) => r.request().method() === "PUT" && new URL(r.url()).pathname === "/api/case",
  );
  await page.getByTestId("confirm-submit").click();
  await expect(page.getByTestId("confirm-left-dialog")).toContainText(
    TEXT["family.confirm.left-one"],
  );
  await page.getByTestId("confirm-left-dialog-confirm").click();
  expect((await submitted).status()).toBe(202);
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByTestId("report-content")).toBeVisible();
  // M6 (Group 3): the save action shows on the full report, and "Fix a line" stays on offer.
  await expect(page.getByTestId("report-download-pdf")).toBeVisible();
  await expect(page.getByTestId("report-fix-a-line")).toBeVisible();
  await expect(page).toHaveURL(/\/report$/);
});

test("S32: a check waiting for a confirmation offers 'Fix a line' on the report", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.route(
    (url) => url.pathname === "/api/report",
    async (route) => {
      const response = await route.fetch();
      const report = await response.json();
      report.checks.notRun = [
        {
          reason: "waiting-for-confirmation",
          label: "Could not run — waiting for your confirmation",
          checks: [{ plainName: "Room days against the stay" }],
        },
      ];
      return route.fulfill({ response, json: report });
    },
  );
  await holdLines(page, HELD);
  await page.reload();
  await expect(page.getByTestId("report-not-run-waiting-for-confirmation")).toContainText(
    "Room days against the stay",
  );
  await page.getByTestId("report-fix-waiting").click();
  await expect(page).toHaveURL(/\/report\/lines$/);
  await expect(page.getByTestId("lines-filter-needs-look")).toBeChecked();
  await expect(page.locator("[data-testid=lines-card]:visible")).toHaveCount(1);
});
