// family-ui code generation Steps 35 and 36 (W15, W17; BR2.6, BR6.3, BR6.4; NFR11.3; S12, S13):
// M6a end to end. A 1,500-line synthetic bill (answered by the test) checks drawing, search and
// filters; the synthetic bill on the real server checks a line fix from the report (S12, S13).
// Phone project only (playwright.config.ts PHONE_ONLY).
import { expect, test } from "@playwright/test";
import { TEXT, tf } from "@/text/catalogue";
import { linesOf, manyLines } from "../../fixtures/synthetic/family-ui/reports";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("1,500 lines: every line is drawn, search and filters work in memory and send nothing", async ({
  page,
}) => {
  await passStartScreen(page);
  await page.route("**/api/lines", (route) =>
    route.fulfill({ json: linesOf(manyLines(1500)), headers: { "Cache-Control": "no-store" } }),
  );
  const sent: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    // The idle keep-alive for real interaction (Step 43) carries only its fixed body, never the
    // search: it is the one call the typing may cause.
    if (url.pathname === "/api/session/keep-alive" && r.postData() === '{"kind":"interaction"}') {
      return;
    }
    if (url.pathname.startsWith("/api/")) sent.push(`${r.method()} ${url.pathname}${url.search}`);
  });
  await page.goto("/report/lines");
  await expect(page.getByTestId("lines-heading")).toBeFocused();
  await expect(page.getByTestId("lines-card")).toHaveCount(1500);
  const before = sent.length;
  await page.getByTestId("lines-search").fill("oxygen");
  await expect(page.getByTestId("lines-status")).toHaveText(
    tf("family.lines.match-count", { count: 30 }),
  );
  await expect(page.locator("[data-testid=lines-card]:visible")).toHaveCount(30);
  await page.getByTestId("lines-search").fill("");
  await page.getByTestId("lines-filter-needs-look").check();
  await expect(page.locator("[data-testid=lines-card]:visible")).toHaveCount(15);
  await page.getByTestId("lines-filter-changed").check();
  await expect(page.locator("[data-testid=lines-card]:visible")).toHaveCount(15);
  expect(sent.slice(before)).toEqual([]);
});

test("S12 and S13: '1,840' from the report is sent as 184000, the report updates, ₹1,840 shows", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const revision = Number(await page.getByTestId("report-content").getAttribute("data-revision"));
  const patches: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && new URL(r.url()).pathname.startsWith("/api/lines/")) {
      patches.push(r.postDataJSON());
    }
  });
  await page.getByTestId("report-fix-a-line").click();
  await expect(page).toHaveURL(/\/report\/lines$/);
  const card = page.getByTestId("lines-card").first();
  await card.getByTestId("lines-fix").click();
  await card.getByTestId("lines-input-netAmount").fill("1,840");
  await card.getByTestId("lines-save").click();
  await expect(page).toHaveURL(/\/report$/);
  expect(patches).toEqual([{ field: "netAmount", newValue: "184000" }]);
  // S13: the report says it is updating, then shows the newer revision.
  await expect(page.getByTestId("report-content")).toHaveAttribute(
    "data-revision",
    String(revision + 1),
    { timeout: 60_000 },
  );
  await expect(page.getByTestId("report-updating")).toHaveCount(0);
  await page.getByTestId("report-fix-a-line").click();
  const fixed = page.getByTestId("lines-card").first();
  await expect(fixed.getByTestId("lines-amount")).toHaveText("₹1,840");
  await expect(fixed.getByTestId("lines-changed")).toHaveText(TEXT["family.lines.changed"]);
  await expect(fixed.getByTestId("lines-undo")).toBeVisible();
});

test("'28k' is refused on the device and nothing is sent", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  let patched = false;
  page.on("request", (r) => {
    if (r.method() === "PATCH") patched = true;
  });
  await page.getByTestId("report-fix-a-line").click();
  const card = page.getByTestId("lines-card").first();
  await card.getByTestId("lines-fix").click();
  await card.getByTestId("lines-input-netAmount").fill("28k");
  await card.getByTestId("lines-save").click();
  await expect(card.getByTestId("lines-input-netAmount")).toBeFocused();
  await expect(card.getByTestId("lines-editor")).toContainText(TEXT["family.lines.need-number"]);
  expect(patched).toBe(false);
});
