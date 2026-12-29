// family-ui code generation Step 37 (W19; BR7.8, BR7.11; NFR Req R-11): M8 end to end with the
// synthetic bill: from the report it works with the connection off, and a direct load of
// /report/desk-summary learns the report online. Phone project only (PHONE_ONLY).
import { expect, test } from "@playwright/test";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ page, context }) => {
  await context.setOffline(false);
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("from the report, the summary opens and closes with the connection off", async ({
  page,
  context,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const heading = await page.getByTestId("report-part-desk-summary").locator("h2").textContent();
  await context.setOffline(true);
  await page.getByTestId("report-desk-full-screen").click();
  await expect(page.getByTestId("desk-heading")).toBeFocused();
  await expect(page.getByTestId("desk-heading")).toHaveText(heading ?? "");
  await page.getByTestId("desk-close").click();
  await expect(page.getByTestId("report-desk-full-screen")).toBeFocused();
  await page.getByTestId("report-desk-full-screen").click();
  await expect(page.getByTestId("desk-full")).toBeVisible();
  expect(heading).not.toBe("");
});

test("a direct load of /report/desk-summary draws the summary, and Close goes to the report", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.goto("/report/desk-summary");
  await expect(page.getByTestId("desk-full")).toBeVisible();
  await expect(page.getByTestId("desk-heading")).toBeFocused();
  await page.getByTestId("desk-close").click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByTestId("report-content")).toBeVisible();
});
