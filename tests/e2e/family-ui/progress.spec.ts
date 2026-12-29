// family-ui code generation Step 27 (W12, W13; BR5.1 to BR5.5; S9, S10, S40): M4 end to end.
// Phone project only. A running or timed-out job is answered by the test where the scenario needs
// one held still; the synthetic bill otherwise runs for real.
import { expect, test, type Page } from "@playwright/test";
import { TEXT, tf } from "@/text/catalogue";
import {
  addFile,
  BASE_URL,
  filesLeft,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

function job(jobState: string) {
  return {
    jobState,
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
    failedPages: 0,
  };
}

async function holdProgress(page: Page, jobState: string) {
  await page.route("**/api/progress", (route) =>
    route.fulfill({ status: 200, json: job(jobState), headers: { "Cache-Control": "no-store" } }),
  );
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("the check moves from M4 to the report without a reload, and the original is deleted", async ({
  page,
}) => {
  await passStartScreen(page);
  await addFile(page, READABLE_FIXTURE);
  let loads = 0;
  page.on("load", () => void (loads += 1));
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/progress$/);
  await expect(page.getByTestId("progress-milestones")).toBeVisible();
  await expect(page).toHaveURL(/\/report$/, { timeout: 60_000 });
  expect(loads).toBe(0);
  await expect.poll(filesLeft, { timeout: 10_000 }).toEqual([]);
});

test("S9: a typed PDF shows the milestones in words and about 5 minutes left", async ({ page }) => {
  await passStartScreen(page);
  await addFile(page, READABLE_FIXTURE);
  await holdProgress(page, "running");
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/progress$/);
  await expect(page.getByTestId("progress-milestone-read-state")).toHaveText(
    TEXT["family.progress.state.done"],
  );
  await expect(page.getByTestId("progress-milestone-checks-state")).toHaveText(
    TEXT["family.progress.state.current"],
  );
  await expect(page.getByTestId("progress-estimate")).toHaveText(
    tf("family.progress.estimate", { minutes: 5 }),
  );
});

test("S40: Back to /upload during the first run says the bill is being checked", async ({
  page,
}) => {
  await passStartScreen(page);
  await addFile(page, READABLE_FIXTURE);
  await holdProgress(page, "running");
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/progress$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/upload$/);
  await expect(page.locator('[data-testid="upload-being-checked"]:visible')).toHaveText(
    TEXT["family.upload.being-checked"],
  );
  await expect(page.locator('[data-testid="upload-see-progress"]:visible')).toBeVisible();
  await expect(page.locator('[data-testid="upload-back-to-report"]:visible')).toHaveCount(0);
});

test("S10: a timed-out job offers Try again and Discard everything", async ({ page }) => {
  await passStartScreen(page);
  await addFile(page, READABLE_FIXTURE);
  await holdProgress(page, "timed-out");
  let retries = 0;
  await page.route("**/api/processing/retry", (route) => {
    retries += 1;
    return route.fulfill({ status: 202, body: "" });
  });
  await page.getByTestId("upload-start-check").click();
  await expect(page.getByTestId("progress-timed-out")).toHaveText(/./);
  await expect(page.getByTestId("progress-discard")).toBeVisible();
  await page.getByTestId("progress-try-again").click();
  await expect.poll(() => retries).toBe(1);
});
