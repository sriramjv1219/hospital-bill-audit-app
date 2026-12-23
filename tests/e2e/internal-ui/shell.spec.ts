// The shell pages' happy paths against the production build (internal-ui code-generation Step 49;
// W1, W2): sign-in draws its form signed out, and Home draws its links for each role. Neither has a
// No access case: sign-in runs no guard and Home is open to every staff role. Desktop only.
import { expect, test } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { pageCases } from "./helpers/pageCases";
import { ownAddress, signIn } from "./helpers/session";

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

pageCases("shell");

test("Home shows each role only the areas it may open", async ({ page }) => {
  const support = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-support")!;
  await signIn(page, support);
  await expect(page.getByTestId("home").getByRole("link")).toHaveCount(1);
  await expect(
    page.getByTestId("home").getByRole("link", { name: "Support material" }),
  ).toBeVisible();
});
