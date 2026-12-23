// Signing in through the local fake provider for the internal-ui specs (code-generation Step 18).
// Every subject is invented; the provider runs on 127.0.0.1 only.
import { expect, type Browser, type Page } from "@playwright/test";
import { CLIENT_ADDRESS_HEADER, FAKE_PROVIDER } from "../../../../playwright.config";
import { E2E_STAFF_ACCOUNTS, type E2eAccount } from "./pages";

/** Each test gets its own client address, so the per-address limits never couple tests. */
export async function ownAddress(page: Page): Promise<void> {
  const n = Math.floor(Math.random() * 250) + 1;
  const m = Math.floor(Math.random() * 250) + 1;
  await page.context().setExtraHTTPHeaders({ [CLIENT_ADDRESS_HEADER]: `198.20.${n}.${m}` });
}

/** Signs `account` in with a second factor and lands on Home. */
export async function signIn(page: Page, account: E2eAccount): Promise<void> {
  const set = await page.request.post(`${FAKE_PROVIDER}/_control`, {
    data: { subject: account.subject, amr: ["pwd", "mfa"], authAgeSeconds: 5 },
  });
  expect(set.ok()).toBe(true);
  await page.goto("/internal/api/auth/sign-in?returnTo=/internal");
  expect(new URL(page.url()).pathname).toBe("/internal");
}

/** What the loaded page shows, for `classifyPage`. */
export async function pageFacts(page: Page) {
  return {
    noAccess: (await page.getByTestId("no-access").count()) > 0,
    notFound: (await page.getByTestId("not-found").count()) > 0,
    guardFailed: (await page.getByTestId("guard-failed").count()) > 0,
  };
}

/** Records every Content-Security-Policy violation the page reports. */
export async function watchViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __violations: string[] }).__violations = seen;
    document.addEventListener("securitypolicyviolation", (e) => {
      seen.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
}

/** The violations recorded so far. */
export async function violations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __violations?: string[] }).__violations ?? []);
}

/** A page of its own, signed in as the admin account (ops and domain-admin), for making records. */
export async function adminPage(browser: Browser, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext(baseURL ? { baseURL } : {});
  const page = await context.newPage();
  await ownAddress(page);
  await signIn(
    page,
    E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-admin")!,
  );
  return page;
}
