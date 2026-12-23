// The per-merge policy check of every built internal page (code-generation Step 18; NFR7.3;
// security-design section 2; cicd-pipeline section 2, R-08), through the shared policyRules module:
// one policy header besides the baseline, a 16-byte nonce on every script and fresh per load, no
// cache-hit header, no-store, noindex, and no violation. Also one client-side move, a
// parser-inserted script and an inline handler that must not run. Desktop only.
import { expect, test, type Page, type Response } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import {
  answerNonce,
  headerValues,
  nonceDiffers,
  pageAnswerRules,
} from "@/units/internal-ui/policy/policyRules";
import { accountFor, builtPages, CLASSIFIER_EXEMPT, classifyPage } from "./helpers/pages";
import {
  adminPage,
  ownAddress,
  pageFacts,
  signIn,
  violations,
  watchViolations,
} from "./helpers/session";
import { Records } from "./records";

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

async function checked(page: Page, response: Response | null) {
  expect(response).not.toBeNull();
  const headers = headerValues(await response!.headersArray());
  const failures = pageAnswerRules(headers, await response!.text(), { allowBaseline: true }).filter(
    (r) => !r.pass,
  );
  expect(failures).toEqual([]);
  return answerNonce(headers);
}

test("the policy check prints its exemptions", () => {
  console.log(`internal-ui page checks: built ${builtPages().join(", ")}`);
  console.log(`internal-ui page checks: exempt ${[...CLASSIFIER_EXEMPT].join(", ")}`);
});

for (const pattern of builtPages()) {
  test(`${pattern} answers the internal policy with a fresh nonce`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const account = accountFor(pattern);
    if (account) await signIn(page, account);
    const address = pathOf(
      pattern,
      await new Records(() => adminPage(browser, baseURL)).valuesFor(pattern),
    );
    const first = await checked(page, await page.goto(address));
    classifyPage(pattern, await pageFacts(page));
    const second = await checked(page, await page.reload());
    expect(nonceDiffers(first, second)).toEqual({ pass: true });
    await page.waitForLoadState("networkidle");
    expect(await violations(page)).toEqual([]);
  });
}

test("a client-side move keeps the policy and the page works", async ({ page }) => {
  // Group 1 builds Home and sign-in only: the move is Home's own title link back to Home, made by
  // the router (the marker set on window survives only a client-side move).
  await signIn(page, accountFor("/internal")!);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => {
    (window as unknown as { __kept: number }).__kept = 1;
  });
  await page.getByRole("banner").getByRole("link").click();
  await expect(page.getByTestId("home")).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1);
  expect(new URL(page.url()).pathname).toBe("/internal");
  expect(await violations(page)).toEqual([]);
});

test("a parser-inserted script and an inline handler do not run under the policy", async ({
  page,
}) => {
  await page.route("**/internal/sign-in", async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      "</body>",
      '<script>window.__injected = 1;</script><img src="/favicon.ico" onload="window.__handler = 1"></body>',
    );
    await route.fulfill({ response, body: html });
  });
  await page.goto("/internal/sign-in");
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => (window as unknown as { __injected?: number }).__injected)).toBe(
    undefined,
  );
  expect(await page.evaluate(() => (window as unknown as { __handler?: number }).__handler)).toBe(
    undefined,
  );
  const seen = await violations(page);
  expect(seen.some((v) => v.startsWith("script-src-elem"))).toBe(true);
  expect(seen.some((v) => v.startsWith("script-src-attr"))).toBe(true);
});
