// family-ui code generation Step 38 (W21; BR7.9, BR8.1 to BR8.3; AC6.3.2; S26): M9 end to end.
// The synthetic bill's report offers no letters (it has no findings), so the letter case answers
// GET /report and GET /letters/{type} with synthetic content; the device wording check then notes
// a word and nothing is sent, and Copy fills the clipboard. The dispute pack is read from the real
// server. Phone project only (PHONE_ONLY).
import { expect, test } from "@playwright/test";
import { TEXT, tf } from "@/text/catalogue";
import { fullReport, letter } from "../../fixtures/synthetic/family-ui/reports";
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

test("S26: a letter opens, a word gets a gentle note, nothing is sent, and Copy works", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  await passStartScreen(page);
  const noStore = { "Cache-Control": "no-store" };
  await page.route(
    (url) => url.pathname === "/api/report",
    (route) => route.fulfill({ json: fullReport(), headers: noStore }),
  );
  await page.route("**/api/letters/*", (route) =>
    route.fulfill({ json: letter(), headers: noStore }),
  );
  await page.goto("/report");
  await page.getByTestId("report-letters-link").click();
  await expect(page).toHaveURL(/\/report\/letters$/);
  await expect(page.getByTestId("letters-heading")).toBeFocused();
  await expect(page.getByTestId("letters-no-contact")).toHaveText(
    TEXT["family.letters.no-contact"],
  );
  const first = page.getByTestId("letters-list").locator("details").first();
  const opened = page.waitForResponse((r) => new URL(r.url()).pathname.startsWith("/api/letters/"));
  await first.locator("summary").click();
  expect((await opened).status()).toBe(200);
  const area = first.getByTestId("letters-text");
  await expect(area).not.toHaveValue("");
  const sent: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) sent.push(r.url());
  });
  await area.fill("Dear billing desk, this looks like a scam.");
  await expect(first.getByTestId("letters-wording")).toHaveText(
    tf("family.letters.wording-note", { term: "scam" }),
  );
  await first.getByTestId("letters-copy").click();
  await expect(first.getByTestId("letters-copied")).toHaveText(TEXT["family.letters.copied"]);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.startsWith("Dear billing desk, this looks like a scam.\n\n")).toBe(true);
  expect(sent).toEqual([]);
});

test("ticking the dispute pack reads GET /report?disputePack=true", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.goto("/report/letters");
  await expect(page.getByTestId("letters-ladder")).toBeVisible();
  const pack = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/report" && url.searchParams.get("disputePack") === "true";
  });
  await page.getByTestId("letters-dispute-pack").check();
  expect((await pack).status()).toBe(200);
  await expect(page.getByTestId("letters-dispute-pack")).toBeChecked();
  await expect(page.getByTestId("letters-download-pdf")).toBeVisible();
});
