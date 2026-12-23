// The support page against the production build (internal-ui code-generation Steps 45 and 49; W23;
// US10.4; BR7.1, BR7.2), signed in as the synthetic support account. Desktop only.
import { expect, test } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { pageCases } from "./helpers/pageCases";
import { ownAddress, signIn, violations, watchViolations } from "./helpers/session";

const SUPPORT = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-support")!;

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

pageCases("support");

test("support reads the support material as headings and lists, and can look nothing up", async ({
  page,
}) => {
  await signIn(page, SUPPORT);
  await page.goto("/internal/support");
  const view = page.getByTestId("markdown-view");
  await expect(view).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(
    view.getByRole("heading", { name: "Why we cannot look up a family's case" }),
  ).toBeVisible();
  await expect(view.getByRole("list").first()).toBeVisible();
  await expect(page.locator("main input, main textarea, main select")).toHaveCount(0);
  await expect(page.getByRole("navigation").getByRole("link")).toHaveCount(1);
  expect(await violations(page)).toEqual([]);
});
