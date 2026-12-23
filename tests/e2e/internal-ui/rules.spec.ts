// The Group 2 rule-library flows against the production build (internal-ui code-generation Steps
// 20 to 25; S2, S6, S7, S20; D4 item 3). Desktop only. Every account, item and change is synthetic
// and every change names "SYNTHETIC - NOT REAL DATA" as its source.
import { expect, test, type Page } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { pageCases } from "./helpers/pageCases";
import { adminPage, ownAddress, signIn, violations, watchViolations } from "./helpers/session";
import { checkRecord, syntheticId } from "./records";

const account = (subject: string) => E2E_STAFF_ACCOUNTS.find((a) => a.subject === subject)!;
const OPS = account("synthetic-e2e-ops");
const SUPPORT = account("synthetic-e2e-support");
const ADMIN = account("synthetic-e2e-admin");
const SYNTHETIC = "SYNTHETIC - NOT REAL DATA";

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

pageCases("rules");

/** The staff ID of the signed-in admin account, read from the accounts list. */
async function adminId(page: Page): Promise<string> {
  const listed = await page.request.get("/internal/api/accounts");
  expect(listed.status()).toBe(200);
  const { rows } = (await listed.json()) as { rows: { accountId: string; displayName: string }[] };
  return rows.find((r) => r.displayName === ADMIN.displayName)!.accountId;
}

/**
 * Clicks an action that may ask for a step-up. A fresh sign-in leaves the second factor inside the
 * 10-minute window and the provider refuses sign-ins older than 5 minutes, so the prompt cannot be
 * forced here; when it shows, the round trip runs through the fake provider. The prompt and the kept
 * fields are covered by the Jest page tests.
 */
async function pressWithStepUp(page: Page, button: string, back: string) {
  await page.getByRole("button", { name: button }).click();
  const prompt = page.getByRole("button", { name: "Confirm it's you" });
  const done = page.getByTestId("action-done");
  await expect(prompt.or(done).first()).toBeVisible();
  if (await prompt.isVisible()) {
    await prompt.click();
    await page.waitForURL(`**${back}`);
    await page.getByRole("button", { name: button }).click();
  }
}

test("D4 item 3: /internal/x/y answers the internal Not found with the policy and noindex", async ({
  page,
}) => {
  await signIn(page, OPS);
  const answer = await page.goto("/internal/x/y");
  // The internal layout streams per request (it awaits connection()), so notFound() runs after the
  // response has started and Next.js keeps 200, adding a noindex meta tag (next/dist/docs not-found).
  expect([200, 404]).toContain(answer?.status());
  await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(1);
  const headers = answer!.headers();
  expect(headers["content-security-policy"]).toContain("nonce-");
  expect(headers["x-robots-tag"]).toContain("noindex");
  expect(headers["cache-control"]).toContain("no-store");
  await expect(page.getByTestId("not-found")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test("support gets No access on the check list", async ({ page }) => {
  await signIn(page, SUPPORT);
  await page.goto("/internal/rules/checks");
  await expect(page.getByTestId("no-access")).toBeVisible();
  await expect(page.getByTestId("check-list")).toHaveCount(0);
});

test("S2: ops switches a check with a reason, stepping up when asked", async ({
  page,
  browser,
  baseURL,
}) => {
  const maker = await adminPage(browser, baseURL);
  const checkId = await checkRecord(maker);
  await maker.context().close();
  await signIn(page, OPS);
  await page.goto(`/internal/rules/checks/${checkId}`);
  await expect(page.getByTestId("check-facts")).toBeVisible();
  const state =
    (await page.getByTestId("check-facts").getByTestId("state-badge").getAttribute("data-state")) ??
    "";
  const target = state === "off" ? "Shadow" : "Off";
  await page.getByRole("radio", { name: target }).check();
  await page.getByRole("textbox").fill("Synthetic end-to-end switch");
  await pressWithStepUp(page, "Switch now", `/internal/rules/checks/${checkId}`);
  await expect(page.getByTestId("action-done")).toContainText("is now in");
  expect(await violations(page)).toEqual([]);
});

test("S7: the admin proposes an item with the form, then approves it with a self-approval reason", async ({
  page,
}) => {
  await signIn(page, ADMIN);
  await page.goto("/internal/rules/reference-items?list=gst-rate");
  await expect(page.getByLabel("Reference list")).toHaveValue("gst-rate");
  await page.getByRole("button", { name: "Add an item" }).click();
  const form = page.getByTestId("one-item-form");
  await form.getByLabel(/^Item key/).fill(`e2e-${syntheticId("x").slice(2, 12).toLowerCase()}`);
  await form.getByLabel(/^Rate/).fill("0.05");
  await form.getByLabel(/^Source/).fill(SYNTHETIC);
  await form.getByLabel(/^Effective from/).fill("01/01/2026");
  await form.getByLabel(/^Review date/).fill("01/01/2027");
  await form.getByLabel(/^Why this change/).fill("Synthetic end-to-end change.");
  await form.getByLabel(/^Where this change comes from/).fill(SYNTHETIC);
  await form.getByRole("button", { name: "Propose the change" }).click();
  await form.getByRole("link", { name: "Open the change" }).click();
  await expect(page.getByTestId("self-approval")).toBeVisible();
  const approve = page.getByRole("button", { name: "Approve" });
  await expect(approve).toBeDisabled();
  await page
    .getByLabel("Why you are approving your own change")
    .fill("Synthetic: one builder, end-to-end run.");
  await approve.click();
  await expect(page.getByTestId("change-approved")).toContainText("Approved.");
  await expect(page.getByTestId("change-closed")).toContainText("Approved");
  expect(await violations(page)).toEqual([]);
});

test("the admin imports a synthetic CSV and S6 problems are named by line before sending", async ({
  page,
}) => {
  await signIn(page, ADMIN);
  const owner = await adminId(page);
  await page.goto("/internal/rules/reference-items?list=gst-rate");
  const header =
    "itemKey,operation,beforeRevision,endOn,rate,source,effectiveFrom,owner,reviewDate";
  const row = (key: string, review = "01/01/2027") =>
    `${key},add,,,0.05,${SYNTHETIC},01/01/2026,${owner},${review}`;
  const prefix = `e2e-csv-${syntheticId("x").slice(2, 10).toLowerCase()}`;
  const bad = [
    header,
    ...Array.from({ length: 40 }, (_, i) => row(`${prefix}-${i}`, i === 36 ? "" : "01/01/2027")),
  ];
  await page.getByTestId("csv-file").setInputFiles({
    name: "synthetic.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(bad.join("\n")),
  });
  await expect(page.getByTestId("csv-problems")).toContainText(
    "Line 38, column reviewDate: Review date is required.",
  );
  const good = [header, ...Array.from({ length: 3 }, (_, i) => row(`${prefix}-ok-${i}`))];
  await page.getByTestId("csv-file").setInputFiles({
    name: "synthetic.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(good.join("\n")),
  });
  await expect(page.getByTestId("csv-ready")).toContainText("3 rows are ready to send.");
  const csv = page.getByTestId("csv-import");
  await csv.getByLabel(/^Why this change/).fill("Synthetic end-to-end import.");
  await csv.getByLabel(/^Where this change comes from/).fill(SYNTHETIC);
  await csv.getByRole("button", { name: "Propose these rows" }).click();
  await expect(csv.getByRole("link", { name: "Open the change" })).toBeVisible();
});

test("S20: a change of 350 edits shows 200, then Load more shows the rest", async ({ page }) => {
  await signIn(page, ADMIN);
  const owner = await adminId(page);
  const prefix = `e2e-big-${syntheticId("x").slice(2, 10).toLowerCase()}`;
  const proposed = await page.request.post("/internal/api/rules/changes", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      why: "Synthetic end-to-end change of 350 edits, never approved.",
      source: SYNTHETIC,
      edits: Array.from({ length: 350 }, (_, i) => ({
        targetType: "reference-item",
        targetKey: `gst-rate/${prefix}-${i}`,
        operation: "add",
        after: {
          value: { rate: 0.05 },
          source: SYNTHETIC,
          effectiveFrom: "2026-01-01",
          owner,
          reviewDate: "2027-01-01",
        },
      })),
    },
  });
  expect(proposed.status(), await proposed.text()).toBe(202);
  const { changeId } = (await proposed.json()) as { changeId: string };
  await page.goto(`/internal/rules/changes/${changeId}`);
  const rows = page.getByTestId("data-table").locator("tbody tr");
  await expect(rows).toHaveCount(200);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(350);
  await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
});

test("the admin opens the catalogue and the labelling settings", async ({ page }) => {
  await signIn(page, ADMIN);
  await page.goto("/internal/rules/catalogue");
  await expect(page.getByTestId("catalogue").getByTestId("data-table")).toBeVisible();
  await page.getByRole("button", { name: "Add an item" }).click();
  await expect(page.getByTestId("one-item-form")).toBeVisible();
  await page.goto("/internal/rules/labelling-settings");
  await expect(page.getByTestId("labelling-settings")).toBeVisible();
  await page.getByRole("button", { name: "Change the settings" }).click();
  await expect(page.getByTestId("one-item-form")).toBeVisible();
});

test("ops reads the overdue list and runs the tools with a step-up", async ({ page }) => {
  await signIn(page, OPS);
  await page.goto("/internal/rules/overdue");
  await expect(page.getByTestId("overdue").getByTestId("data-table")).toBeVisible();
  await page.goto("/internal/rules/tools");
  await pressWithStepUp(page, "Run the declaration sync", "/internal/rules/tools");
  await expect(page.getByTestId("sync-panel").getByTestId("action-done")).toBeVisible();
  // The snapshot needs labelling settings in force; the end-to-end library may have none, and the
  // API then answers NOT_FOUND, shown with its catalogue text. Otherwise the file is downloaded.
  const download = page.waitForEvent("download").then((d) => d.suggestedFilename());
  const refused = page
    .getByTestId("snapshot-panel")
    .getByTestId("error-summary")
    .waitFor()
    .then(() => "refused");
  await page.getByRole("button", { name: "Download the rule snapshot" }).click();
  const outcome = await Promise.race([download, refused]);
  if (outcome === "refused") {
    await expect(page.getByTestId("snapshot-panel")).toContainText("We could not find that item.");
  } else {
    expect(outcome).toBe("rule-snapshot.json");
  }
});
