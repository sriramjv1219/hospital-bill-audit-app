// family-ui code generation Step 43 (W23; US7.4 part, US7.1; BR1.5, BR3.1 to BR3.7, BR7.6; S20,
// S22, S23): the idle warning, the idle end, the back-forward restore guard and the leave prompt on
// a phone. The server's idle clock cannot be moved from the browser, so the status answers are
// given with `page.route` and the browser's timers with `page.clock`. Synthetic bill only.
import { expect, test, type Page, type Route } from "@playwright/test";
import { TEXT, tf } from "@/text/catalogue";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };
const NO_STORE = { "Cache-Control": "no-store" };

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

async function answerStatus(page: Page, answer: (route: Route) => Promise<void>) {
  await page.route((url) => url.pathname === "/api/session/status", answer);
}

test("S20: the warning names the minutes, and Keep going sends only its fixed body", async ({
  page,
}) => {
  await page.clock.install();
  await passStartScreen(page);
  let warn = true;
  await answerStatus(page, (route) =>
    route.fulfill({
      status: 200,
      json: { idleSeconds: warn ? 1_500 : 0, warn, paused: false },
      headers: NO_STORE,
    }),
  );
  const keepAlive: (string | null)[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/session/keep-alive") keepAlive.push(r.postData());
  });
  await page.clock.runFor(60_000);
  await expect(page.getByTestId("idle-warning-text")).toHaveText(
    tf("family.session.idle", { minutes: 5 }),
  );
  warn = false;
  await page.getByTestId("idle-keep-going").click();
  await expect(page.getByTestId("idle-warning")).toHaveCount(0);
  expect(keepAlive).toContain('{"kind":"keep-going"}');
  for (const body of keepAlive) {
    expect(['{"kind":"keep-going"}', '{"kind":"interaction"}']).toContain(body);
  }
});

test("S22: the read at 30:00 answering 401 ends the tab at /?end=ended", async ({ page }) => {
  await page.clock.install();
  await passStartScreen(page);
  let ended = false;
  await answerStatus(page, (route) =>
    ended
      ? route.fulfill({
          status: 401,
          json: { code: "SESSION_INVALID", message: "synthetic" },
          headers: NO_STORE,
        })
      : route.fulfill({
          status: 200,
          json: { idleSeconds: 1_795, warn: true, paused: false },
          headers: NO_STORE,
        }),
  );
  await page.clock.runFor(60_000);
  await expect(page.getByTestId("idle-warning")).toBeVisible();
  ended = true;
  await page.clock.runFor(10_000);
  await expect(page).toHaveURL(/\/\?end=ended$|\/$/);
  await expect(page.getByTestId("start-ending-text")).toHaveText(TEXT["family.start.ended"]);
});

test("S23: after a back-forward restore only 'Checking your session…' shows until the status answers", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await answerStatus(page, async (route) => {
    await held;
    await route.continue();
  });
  // Playwright's Chromium does not keep pages in the back-forward cache, so the restore is the
  // browser's own events: `pagehide` wipes the store, then `pageshow` with `persisted`.
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(page.getByTestId("session-cover-text")).toHaveText(TEXT["family.session.checking"]);
  await expect(page.getByTestId("family-screen")).toHaveAttribute("inert", "");
  await expect(page.getByTestId("report-part-summary")).toHaveCount(0);
  const reloaded = page.waitForEvent("load");
  release();
  await reloaded;
  await expect(page.getByTestId("report-content")).toBeVisible();
  await expect(page.getByTestId("session-cover")).toHaveCount(0);
});

test("the leave prompt is asked while the report is unsaved, and not after a save", async ({
  page,
}) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => dialogs.push(dialog.type()));
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.reload();
  expect(dialogs.filter((d) => d === "beforeunload")).toHaveLength(1);
  await expect(page.getByTestId("report-content")).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await page.getByTestId("report-download-pdf").click();
  await downloaded;
  await expect(page.getByTestId("report-pdf-notice")).toBeVisible();
  await page.reload();
  expect(dialogs.filter((d) => d === "beforeunload")).toHaveLength(1);
});
