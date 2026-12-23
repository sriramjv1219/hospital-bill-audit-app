// The Group 4 admin flows against the production build (internal-ui code-generation Steps 44 and
// 49; W20, W21, W22; BR1.5). Desktop only. Every account is synthetic. No residency decision is
// recorded here: one would open real-bill intake for every later spec on this server, so recording
// is covered by the Jest page test and this spec stops at the browser checks.
import { expect, test, type Page } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { pageCases } from "./helpers/pageCases";
import { ownAddress, signIn, violations, watchViolations } from "./helpers/session";
import { syntheticId } from "./records";

const OPS = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-ops")!;

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

pageCases("admin");

/**
 * Presses an account action. A fresh sign-in keeps the second factor inside its window, so the
 * prompt is not expected; when it shows, the round trip runs through the fake provider and `again`
 * fills the form once more (the allowlist keeps nothing).
 */
async function press(page: Page, panel: string, button: string, again: () => Promise<void>) {
  const scope = page.getByTestId(panel);
  await scope.getByRole("button", { name: button }).click();
  const prompt = scope.getByRole("button", { name: "Confirm it's you" });
  const done = scope.getByTestId("action-done");
  await expect(prompt.or(done).first()).toBeVisible();
  if (await prompt.isVisible()) {
    await prompt.click();
    await page.waitForURL("**/internal/admin/accounts");
    await again();
    await scope.getByRole("button", { name: button }).click();
  }
  await expect(done).toBeVisible();
}

test("ops adds a synthetic support account, then deactivates and anonymises it", async ({
  page,
}) => {
  await signIn(page, OPS);
  await page.goto("/internal/admin/accounts");
  const table = page.getByTestId("accounts-page").getByRole("table");
  await expect(table).toContainText("Synthetic E2E Ops");
  await expect(page.getByTestId("accounts-page")).not.toContainText("synthetic-e2e-ops");
  const name = `Synthetic E2E Added ${syntheticId("x").slice(2, 10)}`;
  const fill = async () => {
    await page.getByTestId("account-name").fill(name);
    await page.getByTestId("account-issuer").fill("https://synthetic-idp.example.test");
    await page.getByTestId("account-subject").fill(`synthetic-e2e-added-${Date.now()}`);
    await page.getByTestId("account-add-roles").getByLabel("Support").check();
  };
  await fill();
  await press(page, "account-add-panel", "Add the account", fill);
  await expect(table).toContainText(name);

  const pick = async () => {
    await page.getByTestId("account-pick").selectOption({ label: name });
  };
  await pick();
  await press(page, "account-deactivate-panel", "Deactivate", pick);
  await expect(table.getByRole("row", { name: new RegExp(name) })).toContainText("Deactivated");

  await pick();
  await page
    .getByTestId("account-anonymise-panel")
    .getByRole("button", { name: "Anonymise" })
    .click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("former-stf_");
  await dialog.getByRole("button", { name: "Yes, anonymise" }).click();
  await press(page, "account-anonymise-panel", "Anonymise", async () => {
    await pick();
    await page
      .getByTestId("account-anonymise-panel")
      .getByRole("button", { name: "Anonymise" })
      .click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Yes, anonymise" }).click();
  });
  await expect(table).not.toContainText(name);
  await expect(table).toContainText("former-stf_");
  expect(await violations(page)).toEqual([]);
});

test("a role change needs at least one role before anything is sent", async ({ page }) => {
  await signIn(page, OPS);
  await page.goto("/internal/admin/accounts");
  await expect(page.getByTestId("accounts-page").getByRole("table")).toBeVisible();
  // The last-ops refusal needs every other ops account changed first, which would break the other
  // specs on this server; it is covered by the Jest page test. Here the browser check is shown.
  await page.getByTestId("account-pick").selectOption({ label: "Synthetic E2E Ops" });
  const roles = page.getByTestId("account-change-roles");
  await roles.getByLabel("Ops").uncheck();
  await expect(
    page.getByTestId("account-roles-panel").getByRole("button", { name: "Set the roles" }),
  ).toBeDisabled();
  await expect(page.getByTestId("account-roles-panel")).toContainText("Choose at least one role.");
});

test("the access log lists entries newest first with no search box", async ({ page }) => {
  await signIn(page, OPS);
  await page.goto("/internal/admin/access-log");
  const table = page.getByTestId("access-log-page").getByRole("table");
  await expect(table).toBeVisible();
  // Opening the log is logged itself (BR11.7): the newest entry reads the access log.
  await page.reload();
  await expect(table.getByRole("row").nth(1)).toContainText("access-log");
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await expect(page.getByTestId("access-log-page").getByRole("textbox")).toHaveCount(0);
  const times = await table
    .locator("time")
    .evaluateAll((els) => els.map((e) => e.getAttribute("datetime") ?? ""));
  expect([...times].sort().reverse()).toEqual(times);
});

test("the residency page says no decision is in force and checks the form first", async ({
  page,
}) => {
  await signIn(page, OPS);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/residency-decision")) sent.push(r.url());
  });
  await page.goto("/internal/admin/residency");
  await expect(page.getByTestId("residency-none")).toBeVisible();
  await page.getByRole("button", { name: "Record the decision" }).click();
  await expect(page.getByText("Choose the date the decision was made.")).toBeVisible();
  await expect(page.getByText("This is required.").first()).toBeVisible();
  expect(sent).toEqual([]);
  expect(await violations(page)).toEqual([]);
});
