// family-ui code generation Step 42 (W22, W24, W25; US7.1; BR7.6, BR9.5, BR12.1 to BR12.3; S24,
// S37; AC7.1.1 to AC7.1.5): M10 and the Discard dialog end to end on a phone. Synthetic bill only.
import { expect, test } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ page }) => {
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("the full journey ends at the Done view through M10", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.getByTestId("report-finish").click();
  await expect(page).toHaveURL(/\/finish$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(TEXT["family.finish.heading"]);
  // The save action is the first focus target (W22 step 1).
  await expect(page.getByTestId("finish-download-pdf")).toBeFocused();
  await expect(page.getByTestId("finish-storage-yes")).toBeVisible();
  await page.getByTestId("finish-storage-no").click();
  await expect(page.getByTestId("finish-storage-thanks")).toBeVisible();
  await page.getByTestId("finish-finish").click();
  await expect(page.getByTestId("finish-reminder-text")).toHaveText(TEXT["family.finish.unsaved"]);
  await page.getByTestId("finish-reminder-confirm").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("start-ending-text")).toHaveText(TEXT["family.start.done"]);
  await expect(page.getByTestId("start-new-check")).toBeVisible();
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
  expect((await page.request.get("/api/session/status")).status()).toBe(401);
});

test("S37: a reload of /finish reads the report again, asks again and reminds", async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => dialogs.push(dialog.type()));
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.getByTestId("report-finish").click();
  await expect(page.getByTestId("finish-download-pdf")).toBeVisible();
  // The unsaved report asks for the browser's leave prompt (BR7.6).
  await page.reload();
  expect(dialogs).toContain("beforeunload");
  await expect(page.getByTestId("finish-storage-yes")).toBeVisible();
  await page.getByTestId("finish-finish").click();
  await expect(page.getByTestId("finish-reminder")).toBeVisible();
  await page.getByTestId("finish-reminder-cancel").click();
  await expect(page.getByTestId("finish-reminder")).toHaveCount(0);
});

test("S24: Discard with an unsaved report adds the unsaved line and Download first", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.getByTestId("report-discard").click();
  await expect(page.getByTestId("report-discard-dialog-text")).toHaveText(
    TEXT["family.session.discard-unsaved"],
  );
  await expect(page.getByTestId("report-discard-dialog-save-download-pdf")).toBeVisible();
  // Cancel sends nothing; the report stays.
  await page.getByTestId("report-discard-dialog-cancel").click();
  await expect(page.getByTestId("report-content")).toBeVisible();
  await page.getByTestId("report-discard").click();
  await page.getByTestId("report-discard-dialog-confirm").click();
  await expect(page.getByTestId("start-ending-text")).toHaveText(TEXT["family.start.discarded"]);
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});
