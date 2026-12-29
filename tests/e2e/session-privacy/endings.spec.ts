// session-privacy's endings end to end (code-generation Step 29; BR1.3, BR7.1, BR7.4; CN-SP12;
// S15, S23). Synthetic fixtures only. The idle end at 30:00 is covered by the unit and scenario
// tests with a fake clock (tests/unit/session-privacy/scenarios): the server's clock cannot be
// moved from the browser.
import { expect, test } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import {
  BASE_URL,
  discardEverything,
  filesLeft,
  finishCheck,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

test("Discard everything shows 'Your documents were deleted.' and leaves nothing", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await discardEverything(page);
  // family-ui Step 42: the Discarded view at `/` carries the same text.
  await expect(page.getByTestId("start-ending-text")).toHaveText(TEXT["report.deleted"]);
  expect(await filesLeft()).toEqual([]);
  expect(await sessionFoldersLeft()).toEqual([]);
  const after = await page.request.get("/api/session/status");
  expect(after.status()).toBe(401);
});

test("I'm done ends the session and shows that the documents were deleted", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await finishCheck(page);
  // family-ui Step 42: "I'm done" goes through M10 to the Done view, whose text says the documents
  // and the check were deleted.
  await expect(page.getByTestId("start-ending-text")).toHaveText(TEXT["family.start.done"]);
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("S23: two tabs of one browser; tab B discards and tab A's next request is 401", async ({
  context,
}) => {
  const a = await context.newPage();
  await passStartScreen(a);
  await uploadAndCheck(a, READABLE_FIXTURE);
  const b = await context.newPage();
  await b.goto("/report");
  await expect(b.getByTestId("report-content")).toBeVisible();
  await discardEverything(b);
  const fromA = await a.request.get("/api/report");
  expect(fromA.status()).toBe(401);
  expect((await fromA.json()).code).toBe("SESSION_INVALID");
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("the session status is read-only and keep-alive answers 204", async ({ page }) => {
  await passStartScreen(page);
  const status = await page.request.get("/api/session/status");
  expect(status.status()).toBe(200);
  expect(await status.json()).toMatchObject({ warn: false, paused: false });
  const kept = await page.request.post("/api/session/keep-alive", {
    headers: { Origin: BASE_URL },
  });
  expect(kept.status()).toBe(204);
  await page.request.delete("/api/session", { headers: { Origin: BASE_URL } });
});
