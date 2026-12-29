// family-ui code generation Step 25 (W4 to W11; BR4.1 to BR4.8; S4, S6, S7): M3 end to end with
// synthetic files only. Phone project only. A 503 on announce is answered by the test, and its
// resends are timed on the page's fake clock.
import path from "node:path";
import { expect, test } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import {
  addFile,
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  receivedRows,
  sessionFoldersLeft,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };
const PHOTOS = ["photo.png", "photo.webp", "photo-orientation-6.jpg"].map((name) =>
  path.resolve(__dirname, "../../fixtures/synthetic/document-intake", name),
);

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("the stay question comes before any file (BR4.1)", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("start-start").click();
  await page.getByTestId("consent-whose-self").check();
  await page.getByTestId("consent-authorised").check();
  await page.getByTestId("consent-agree").check();
  await page.getByTestId("consent-continue").click();
  await expect(page).toHaveURL(/\/upload$/);
  await expect(page.getByTestId("upload-choose-files")).toHaveAttribute("aria-disabled", "true");
  // Marked unavailable, not disabled: a press still announces why (BR4.1).
  await page.getByTestId("upload-choose-files").click({ force: true });
  await expect(page.getByTestId("upload-message")).toHaveText(TEXT["family.upload.stage-first"]);
  await page.getByTestId("upload-stage-at-discharge").check();
  await expect(page.getByTestId("upload-choose-files")).not.toHaveAttribute("aria-disabled");
});

test("S4: three photos in one choice and a PDF in another use two grouping keys", async ({
  page,
}) => {
  await passStartScreen(page);
  const keys: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/uploads") {
      keys.push((r.postDataJSON() as { groupingKey: string }).groupingKey);
    }
  });
  await page.getByTestId("upload-file-input").setInputFiles(PHOTOS);
  // All three photos are received before the PDF is added: `addFile` counts the received rows
  // first and waits for one more, so a count taken while the photos were still arriving (0 on a
  // slow runner, then 2 at once) never equals its target.
  await expect(receivedRows(page)).toHaveCount(3, { timeout: 30_000 });
  await addFile(page, READABLE_FIXTURE);
  const rows = page.locator('[data-testid="upload-row"]:visible');
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasNot: page.locator('[data-state="refused"]') })).toHaveCount(4);
  expect(keys).toHaveLength(4);
  expect(new Set(keys.slice(0, 3)).size).toBe(1);
  expect(new Set(keys).size).toBe(2);
});

test("S6: after a reload a received file shows its type and pages, not its name", async ({
  page,
}) => {
  await passStartScreen(page);
  await addFile(page, READABLE_FIXTURE);
  await page.reload();
  const row = page.getByTestId("upload-row");
  await expect(row).toHaveAttribute("data-state", /done|released/);
  await expect(row.getByTestId("upload-row-name")).not.toHaveText("skeleton-bill.pdf");
  await expect(row.getByTestId("upload-row-state")).toContainText(/Received|Read/);
});

test("S7: a 21st file is refused in the browser and the 20 stay", async ({ page }) => {
  await passStartScreen(page);
  // Nothing needs to reach the server for the browser-side limit: announces are held at 503.
  await page.route("**/api/uploads", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 503, json: { code: "INTERNAL", message: "synthetic" } })
      : route.continue(),
  );
  const files = Array.from({ length: 21 }, (_, i) => ({
    name: `synthetic-${i + 1}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 synthetic"),
  }));
  await page.getByTestId("upload-file-input").setInputFiles(files);
  const rows = page.locator('[data-testid="upload-row"]:visible');
  await expect(rows).toHaveCount(21);
  await expect(rows.nth(20)).toHaveAttribute("data-state", "refused");
  await expect(rows.nth(20).getByTestId("upload-row-state")).toHaveText(
    TEXT["family.upload.error.limit-files"],
  );
  await expect(
    page.locator('[data-testid="upload-row"][data-state="refused"]:visible'),
  ).toHaveCount(1);
});

test("a 503 on announce is sent again after 1, 2, 4 and 8 s, then the file is paused", async ({
  page,
}) => {
  await passStartScreen(page);
  let announces = 0;
  await page.route("**/api/uploads", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    announces += 1;
    return route.fulfill({ status: 503, json: { code: "INTERNAL", message: "synthetic" } });
  });
  await page.clock.install();
  await page.getByTestId("upload-file-input").setInputFiles(READABLE_FIXTURE);
  await expect.poll(() => announces).toBe(1);
  for (const [i, wait] of [1_000, 2_000, 4_000, 8_000].entries()) {
    await page.clock.runFor(wait);
    await expect.poll(() => announces).toBe(i + 2);
  }
  const row = page.getByTestId("upload-row");
  await expect(row).toHaveAttribute("data-state", "paused");
  await expect(row.getByTestId("upload-row-state")).toHaveText(TEXT["family.upload.row.paused"]);
  await page.unroute("**/api/uploads");
  await row.getByTestId("upload-row-retry").click();
  await expect(row).toHaveAttribute("data-state", /done|released/, { timeout: 30_000 });
});
