// family-ui code generation Step 30: a synthetic bill from M1 to M5 and the first report on a
// phone, every original deleted after reading and the session folder empty after Discard
// (team.md), and a 401 mid-journey ending at `/?end=ended`. Synthetic files only.
import { expect, test } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import {
  addFile,
  BASE_URL,
  filesLeft,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test("M1 to M5 and the first report, then Discard leaves nothing", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("start-heading")).toBeVisible();
  await passStartScreen(page);
  await addFile(page, READABLE_FIXTURE);
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/progress$/);
  await expect(page).toHaveURL(/\/report$/, { timeout: 60_000 });
  await expect(page.getByTestId("report-content")).toBeVisible();
  // M5 from the report's lines: the stay is shown pre-filled and the case is sent.
  await page.goto("/confirm");
  await expect(page.getByTestId("confirm-heading")).toHaveText(TEXT["family.confirm.heading"]);
  await page.getByTestId("confirm-submit").click();
  const dialog = page.getByTestId("confirm-left-dialog");
  if (await dialog.isVisible()) await page.getByTestId("confirm-left-dialog-confirm").click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByTestId("report-content")).toBeVisible();
  await expect.poll(filesLeft, { timeout: 10_000 }).toEqual([]);
  await page.getByTestId("report-discard").click();
  await expect(page.getByTestId("report-ended")).toBeVisible();
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("a 401 mid-journey ends the tab at /?end=ended", async ({ page }) => {
  await passStartScreen(page);
  const ended = await page.request.delete("/api/session", { headers: OWN });
  expect([200, 202]).toContain(ended.status());
  const landed = page.waitForURL(/\/\?end=ended$/);
  await page.getByTestId("upload-file-input").setInputFiles(READABLE_FIXTURE);
  await landed;
  await expect(page.getByTestId("start-ended")).toBeVisible();
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});
