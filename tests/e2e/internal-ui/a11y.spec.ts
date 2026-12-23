// axe-core with the WCAG 2.2 AA rules on every built internal page and every open dialog (code-
// generation Step 18; NFR12.1). Desktop only.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { accountFor, builtPages, classifyPage } from "./helpers/pages";
import { adminPage, ownAddress, pageFacts, signIn } from "./helpers/session";
import { Records } from "./records";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

for (const pattern of builtPages()) {
  test(`${pattern} has no WCAG 2.2 AA violation`, async ({ page, browser, baseURL }) => {
    const account = accountFor(pattern);
    if (account) await signIn(page, account);
    await page.goto(
      pathOf(pattern, await new Records(() => adminPage(browser, baseURL)).valuesFor(pattern)),
    );
    classifyPage(pattern, await pageFacts(page));
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(results.violations).toEqual([]);
    for (const trigger of await page.locator('[aria-haspopup="dialog"]').all()) {
      await trigger.click();
      const dialog = await new AxeBuilder({ page })
        .include('[role="dialog"], [role="alertdialog"]')
        .withTags(WCAG_TAGS)
        .analyze();
      expect(dialog.violations).toEqual([]);
      await page.keyboard.press("Escape");
    }
  });
}

test("the sign-in failure states have no WCAG 2.2 AA violation", async ({ page }) => {
  // No access, Not found and the fail-closed page are reached through built guarded pages from
  // Group 2 on; their content is covered by the Jest render tests until then.
  for (const reason of ["failed", "second-step"]) {
    await page.goto(`/internal/sign-in?reason=${reason}`);
    await expect(page.getByTestId("sign-in").getByRole("alert")).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()).violations).toEqual([]);
  }
});
