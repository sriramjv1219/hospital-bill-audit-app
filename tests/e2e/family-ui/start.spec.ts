// family-ui code generation Step 21 (W1; US1.2; BR1.7 to BR1.10; S1, S35, S36): M1 and the ending
// views end to end. Phone project only. Nothing is uploaded; only made-up sessions are started.
import { expect, test } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import { BASE_URL, sessionFoldersLeft, startSession } from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ page }) => {
  await page.request.delete("/api/session", { headers: OWN });
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("M1 shows the start content and starts no session on load", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("start-heading")).toHaveText(TEXT["family.start.heading"]);
  await expect(page.getByTestId("start-start")).toBeEnabled();
  const cookies = (await page.context().cookies()).filter((c) => c.name === "hbc_session");
  expect(cookies).toEqual([]);
  await startSession(page);
  const started = (await page.context().cookies()).filter((c) => c.name === "hbc_session");
  expect(started).toHaveLength(1);
});

test("S1: /upload in a new browser loads / with no message", async ({ page }) => {
  await page.goto("/upload");
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.getByTestId("start-start")).toBeVisible();
  await expect(page.getByTestId("start-error")).toHaveCount(0);
});

test("S36: Back to / before agreeing shows M1 as drawn, and Leave ends the session", async ({
  page,
}) => {
  await startSession(page);
  await page.goBack();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.locator('[data-testid="start-start"]:visible')).toBeEnabled();
  await expect(page.locator('[data-testid="start-continue"]:visible')).toHaveCount(0);
  const deletes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "DELETE" && r.url().endsWith("/api/session")) deletes.push(r.url());
  });
  await page.locator('[data-testid="start-leave"]:visible').click();
  await expect(page.getByTestId("start-left")).toHaveText(TEXT["family.start.left"]);
  expect(deletes).toHaveLength(1);
});

test("S35: the ended view sends nothing on load, and 'Start a new check' loads M1", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) calls.push(r.url());
  });
  await page.goto("/?end=ended");
  await expect(page.getByTestId("start-ended")).toBeVisible();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  expect(calls).toEqual([]);
  await page.getByTestId("start-new-check").click();
  await expect(page.getByTestId("start-start")).toBeEnabled();
  await expect(page.getByTestId("start-continue")).toHaveCount(0);
});

test("the discarded view offers no new check", async ({ page }) => {
  await page.goto("/?end=discarded");
  await expect(page.getByTestId("start-ending-text")).toHaveText(TEXT["family.start.discarded"]);
  await expect(page.getByTestId("start-new-check")).toHaveCount(0);
});
