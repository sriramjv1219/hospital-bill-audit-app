// Privacy checks of the internal pages (code-generation Step 18; NFR7.9, NFR8.1; BR1.6): after each
// workflow no storage area holds the synthetic canary; showing a test-set link makes no prefetch
// request; console output holds no canary. Desktop only. Every value is synthetic.
import { expect, test, type Page } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { accountFor, builtPages } from "./helpers/pages";
import { adminPage, ownAddress, signIn } from "./helpers/session";
import { Records } from "./records";

/** The synthetic canaries: what the pages draw that must stay in the page (staff names, record IDs). */
const CANARIES = ["Synthetic E2E", "tbl_", "arn_", "chg_"];

async function storageDump(page: Page): Promise<string> {
  const state = await page.context().storageState();
  const session = await page.evaluate(() => JSON.stringify({ ...window.sessionStorage }));
  const local = await page.evaluate(() => JSON.stringify({ ...window.localStorage }));
  const caches = await page.evaluate(async () =>
    "caches" in window ? (await window.caches.keys()).join(",") : "",
  );
  const idb = await page.evaluate(async () =>
    "indexedDB" in window && indexedDB.databases
      ? (await indexedDB.databases()).map((d) => d.name).join(",")
      : "",
  );
  return [JSON.stringify(state.origins), session, local, caches, idb].join("\n");
}

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

test("no storage area or console line holds the canary after each built page", async ({
  page,
  browser,
  baseURL,
}) => {
  const lines: string[] = [];
  page.on("console", (m) => lines.push(m.text()));
  const records = new Records(() => adminPage(browser, baseURL));
  for (const pattern of builtPages()) {
    await page.context().clearCookies();
    // A fresh client address per page, so the per-address sign-in limit is never reached.
    await ownAddress(page);
    const account = accountFor(pattern);
    if (account) await signIn(page, account);
    await page.goto(pathOf(pattern, await records.valuesFor(pattern)));
    await page.waitForLoadState("networkidle");
    const dump = await storageDump(page);
    for (const word of CANARIES) expect(dump).not.toContain(word);
  }
  for (const word of CANARIES) expect(lines.join("\n")).not.toContain(word);
});

test("showing a test-set link makes no prefetch request", async ({ page }) => {
  const prefetched: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (
      url.pathname.startsWith("/internal/test-set") ||
      url.pathname.startsWith("/internal/quality")
    ) {
      prefetched.push(url.pathname);
    }
  });
  await signIn(page, accountFor("/internal")!);
  await page.waitForLoadState("networkidle");
  const links = page.locator('a[href^="/internal/test-set"], a[href^="/internal/quality"]');
  // Home draws test-set and quality links once those pages are built (Groups 3 and 4).
  test.skip((await links.count()) === 0, "no test-set or quality page is built yet");
  for (const link of await links.all()) await link.hover();
  await page.waitForTimeout(500);
  expect(prefetched).toEqual([]);
});
