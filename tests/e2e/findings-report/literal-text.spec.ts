// Markup from a bill is shown as literal characters (findings-report plan Step 22; NFR7.6). The
// report screen is given a synthetic report content whose line description holds markup and
// script text, through route interception of `/api/report`: the skeleton's reader stand-in cannot
// produce such a line, and the hospital name is not part of the report content (it appears only in
// letters). The screen must draw the text as text nodes, run no script and load no image, and the
// PDF built on the device must carry the same characters as text. The letter half (a hospital name
// holding markup) switches on with family-ui's letter page.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { BASE_URL, startSession } from "../skeleton/helpers";

const FIXTURE = path.resolve(
  __dirname,
  "../../fixtures/synthetic/findings-report/report-content-markup.json",
);

/** The markup the synthetic line description holds. */
const MARKUP = `<script>window.__markup=1</script><img src=x onerror="window.__markup=2"> & GLOVES`;

test("markup in a line description shows as literal text on screen and in the PDF", async ({
  page,
}) => {
  const body = await readFile(FIXTURE, "utf8");
  expect(body).toContain(JSON.stringify(MARKUP).slice(1, -1));
  const imageRequests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "image") imageRequests.push(request.url());
  });
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  });
  await page.route("**/api/report", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "Cache-Control": "no-store" },
      body,
    }),
  );

  // A live session (family-ui Step 43): the idle watch and the file-ID rebuild read the session,
  // and a 401 there ends a tab, as on any family address.
  await startSession(page);
  await page.goto("/report");
  const appendix = page.getByTestId("report-part-appendix");
  await expect(appendix).toContainText(MARKUP);
  await expect(page.getByTestId("report-part-findings")).toContainText(MARKUP);

  // Nothing from the text became an element, ran, or was fetched.
  expect(await page.locator("[data-testid='report-content'] script").count()).toBe(0);
  expect(await page.locator("[data-testid='report-content'] img").count()).toBe(0);
  expect(await page.evaluate(() => (window as { __markup?: number }).__markup)).toBeUndefined();
  expect(imageRequests.filter((url) => url.endsWith("/x"))).toEqual([]);
  expect(dialogs).toEqual([]);
  const firstRow = appendix.locator("p").first();
  expect(await firstRow.evaluate((p) => p.children.length)).toBe(0);

  // The PDF is built on the device and carries the same characters as PDF text.
  const downloadStarted = page.waitForEvent("download");
  await page.getByTestId("report-download-pdf").click();
  const download = await downloadStarted;
  const pdf = (await readFile(await download.path())).toString("latin1");
  expect(pdf.startsWith("%PDF-1.4")).toBe(true);
  expect(pdf).toContain("<script>window.__markup=1</script><img");
  expect(pdf).toContain('onerror="window.__markup=2">');
  expect(pdf).not.toMatch(/\/JavaScript|\/JS\b|\/OpenAction/);
  expect(await page.evaluate(() => (window as { __markup?: number }).__markup)).toBeUndefined();
  await page.request.delete("/api/session", { headers: { Origin: BASE_URL } });
});

test("the letter half: a hospital name holding markup (switches on with family-ui)", async ({
  page,
}) => {
  // Until family-ui builds the letter page, the letters route answers 500 INTERNAL (not built)
  // and there is no page to render a letter on.
  const letterPage = await page.goto("/letters/billing-query-list");
  const built = letterPage !== null && letterPage.status() === 200;
  if (!built) {
    test.info().annotations.push({ type: "pending", description: "letter page not built yet" });
    expect(letterPage?.status()).toBe(404);
    return;
  }
  throw new Error("The letter page exists: write the letter half of this check (NFR7.6).");
});
