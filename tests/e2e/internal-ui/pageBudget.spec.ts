// The page-weight check of every internal page (internal-ui code-generation Step 48; NFR11.1,
// NFR11.3; performance-design section 6; cicd-pipeline section 2). Desktop only. Each page is
// opened from a cold start in a fresh browser context, signed in through a separate context's
// cookies, until the network has been idle for 500 ms. Its first-load JavaScript is the sum of the
// compressed body bytes (`encodedBodySize`) of every script it loaded: at most 300 KB, or 500 KB on
// the dashboard and the run page. `recharts-wrapper`, a class name in Recharts' own code, must be in
// a loaded script on those two pages (the check's positive control) and on no other page.
import { expect, test, type Browser } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { accountFor, builtPages } from "./helpers/pages";
import { CLIENT_ADDRESS_HEADER } from "../../../playwright.config";
import { adminPage, signIn } from "./helpers/session";
import { Records, runRecord, testBillRecord } from "./records";
import { budgetFor, CHART_MARKER, CHART_PAGES, largestScripts } from "./helpers/budget";

/** A signed-in session's cookies, made in a context of its own so the measured one is cold. */
async function sessionState(
  browser: Browser,
  baseURL: string | undefined,
  pattern: string,
  address: Record<string, string>,
) {
  const context = await browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    extraHTTPHeaders: address,
  });
  const page = await context.newPage();
  const account = accountFor(pattern);
  if (account) await signIn(page, account);
  const state = await context.storageState();
  await context.close();
  return state;
}

for (const pattern of builtPages()) {
  test(`${pattern} stays within its first-load script budget`, async ({ browser, baseURL }) => {
    const values = await new Records(() => adminPage(browser, baseURL)).valuesFor(pattern);
    if (pattern === "/internal/quality/dashboard") {
      // The dashboard draws its charts only after a run: make sure one exists.
      const maker = await adminPage(browser, baseURL);
      await runRecord(maker, await testBillRecord(maker));
      await maker.context().close();
    }
    const address = {
      [CLIENT_ADDRESS_HEADER]: `198.21.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`,
    };
    const storageState = await sessionState(browser, baseURL, pattern, address);
    const context = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      storageState,
      extraHTTPHeaders: address,
    });
    const page = await context.newPage();
    await page.goto(pathOf(pattern, values), { waitUntil: "networkidle" });
    if (CHART_PAGES.has(pattern)) {
      await expect(page.getByTestId("figure-chart").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
    }
    const scripts = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter(
          (e) =>
            (e as PerformanceResourceTiming).initiatorType === "script" ||
            /\.js(\?|$)/.test(e.name),
        )
        .map((e) => ({ url: e.name, bytes: (e as PerformanceResourceTiming).encodedBodySize })),
    );
    const total = scripts.reduce((sum, s) => sum + s.bytes, 0);
    const limit = budgetFor(pattern);
    expect(
      total,
      `${pattern}: ${total} compressed script bytes, limit ${limit}; largest: ${largestScripts(scripts)}`,
    ).toBeLessThanOrEqual(limit);
    const texts = await Promise.all(
      [...new Set(scripts.map((s) => s.url))].map(async (url) =>
        (await context.request.get(url)).text(),
      ),
    );
    const marked = texts.some((text) => text.includes(CHART_MARKER));
    expect(marked, `${pattern}: ${CHART_MARKER} found ${marked}`).toBe(CHART_PAGES.has(pattern));
    await context.close();
  });
}
