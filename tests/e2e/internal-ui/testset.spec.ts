// The Group 3 test-set flows against the production build (internal-ui code-generation Steps 31 to
// 39; W9 to W15; S3, S8, S15, S16). Desktop only. Every bill, label and file is synthetic.
//
// The end-to-end server holds no real bill: no residency decision can be recorded there (NFR7.12),
// so a consented bill cannot be registered, and a beta bill arrives only through the hand-over,
// which is off. A synthetic bill takes no pages and is never labelled by people. So the flows that
// need a real bill (the label page, the identifier check with pages, the closed uploads of a bill
// awaiting the check) run against the real pages with the bill's own reads answered by the test
// (`page.route`), while every write the server can take (the page upload's refusal, registering,
// withdrawing) goes to the real API. Listed for code-summary.md.
import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "./helpers/pages";
import { pageCases } from "./helpers/pageCases";
import { ownAddress, signIn, violations, watchViolations } from "./helpers/session";
import { syntheticId, testBillRecord } from "./records";

const OPS = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-ops")!;
const SUPPORT = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-support")!;
const ADMIN = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-admin")!;

const COVERAGE = {
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  documentFormat: "pdf",
  captureQuality: "digital",
  hasDischargeSummary: true,
};
/** A made-up 1 x 1 PNG for the page pictures the test answers. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** A made-up one-page PDF header: the API refuses the upload before reading its content. */
const PDF = Buffer.from("%PDF-1.4\n% SYNTHETIC - NOT REAL DATA\n");

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
  await watchViolations(page);
});

pageCases("testset");

const json = (route: Route, status: number, body?: unknown) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
    body: body === undefined ? "" : JSON.stringify(body),
  });

/** Answers a bill's page pictures with the made-up PNG. */
async function pictures(target: Page | BrowserContext) {
  await target.route(/\/internal\/api\/(test-bills|quarantine)\/[^/]+\/pages\/\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      headers: { "cache-control": "no-store" },
      body: PNG,
    }),
  );
}

test("support opens the test bills and gets No access, with no data read (S3)", async ({
  page,
}) => {
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/internal/api/test-bills")) reads.push(r.url());
  });
  await signIn(page, SUPPORT);
  await page.goto("/internal/test-set/bills");
  await expect(page.getByTestId("no-access")).toBeVisible();
  expect(reads).toEqual([]);
});

test("the bill list filters on the server and the queue is one call", async ({ page }) => {
  await signIn(page, ADMIN);
  const testBillId = await testBillRecord(page);
  await page.goto("/internal/test-set/bills");
  await page.getByLabel("Source").selectOption("synthetic");
  await expect(page.getByRole("link", { name: testBillId })).toBeVisible();
  const queue = page.waitForRequest((r) => r.url().includes("/internal/api/test-bills?"));
  await page.goto("/internal/test-set/labelling");
  const url = new URL((await queue).url());
  expect(Object.fromEntries(url.searchParams)).toEqual({
    limit: "200",
    ownLabel: "missing",
    realOnly: "true",
    state: "in-set",
  });
  await expect(page.getByTestId("labelling-queue-empty")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test("ops adds a synthetic bill, and a consented one is refused while no residency decision is in force", async ({
  page,
}) => {
  await signIn(page, OPS);
  await page.goto("/internal/test-set/bills/new");
  const coverage = async () => {
    await page.getByLabel("Format").selectOption("pdf");
    await page.getByLabel("Capture quality").selectOption("digital");
    await page.getByLabel("State", { exact: true }).fill("kerala");
    await page.getByLabel("Hospital type").fill("private");
    await page.getByLabel("Procedure").fill("appendectomy");
    await page.getByLabel("Bill type").selectOption("final");
    await page.getByLabel("Discharge summary").selectOption("yes");
  };
  const id = syntheticId("tbl");
  await page.getByLabel("Synthetic", { exact: true }).check();
  await page.getByLabel("Test-bill ID from the generator").fill(id);
  await page.getByLabel("Answer-key fingerprint (SHA-256)").fill("ab".repeat(32));
  await page.getByLabel("Generator version").fill("accuracy-gen-1");
  await coverage();
  await page.getByRole("button", { name: "Add the bill" }).click();
  await expect(page.getByTestId("action-done")).toContainText(`Bill ${id} was added.`);

  await page.getByLabel("Consented", { exact: true }).check();
  await page.getByLabel("Date the consent was given").fill("2026-11-30");
  await page.getByLabel("Reference code on the consent form").fill("SYNTH1234");
  await coverage();
  await page.getByRole("button", { name: "Add the bill" }).click();
  await expect(page.getByTestId("error-summary")).toContainText(
    "Real bills cannot be added until the data-residency decision has been recorded.",
  );
  await expect(page.getByTestId("add-residency").getByRole("link")).toHaveAttribute(
    "href",
    "/internal/admin/residency",
  );
  expect(await violations(page)).toEqual([]);
});

test("a synthetic bill with no pages shows its facts and takes no upload", async ({ page }) => {
  await signIn(page, OPS);
  const testBillId = await testBillRecord(page);
  await page.goto(`/internal/test-set/bills/${testBillId}`);
  await expect(page.getByTestId("bill-facts")).toContainText("No pages yet");
  await expect(page.getByTestId("bill-synthetic-pages")).toBeVisible();
  await expect(page.getByTestId("uploader")).toHaveCount(0);
});

test("a bill awaiting its pages says uploads are closed when the real API refuses the page (D4 item 2)", async ({
  page,
}) => {
  await signIn(page, OPS);
  const testBillId = await testBillRecord(page);
  // The bill's facts are answered as a consented bill awaiting the check; the upload is the API's.
  await page.route(new RegExp(`/internal/api/test-bills/${testBillId}$`), (route) =>
    json(route, 200, {
      testBillId,
      source: "consented",
      state: "awaiting-check",
      coverage: COVERAGE,
      registeredAt: new Date().toISOString(),
      pages: [],
    }),
  );
  const upload = page.waitForResponse((r) => r.url().endsWith(`/test-bills/${testBillId}/uploads`));
  await page.goto(`/internal/test-set/bills/${testBillId}`);
  await page.getByTestId("uploader-file").setInputFiles({
    name: "synthetic-page.pdf",
    mimeType: "application/pdf",
    buffer: PDF,
  });
  await page.getByRole("button", { name: "Upload the page" }).click();
  const answer = await upload;
  expect(answer.ok()).toBe(false);
  expect(((await answer.json()) as { code: string }).code).toBe("REAL_BILLS_NOT_ALLOWED");
  await expect(page.getByTestId("uploads-closed")).toContainText(
    "Page uploads are closed until the data-residency decision is recorded",
  );
  await expect(page.getByTestId("bill-facts")).toContainText("No pages yet");
  expect(await violations(page)).toEqual([]);
});

test("the identifier check confirms Identifier found before sending, and handles no pages", async ({
  page,
}) => {
  await signIn(page, ADMIN);
  const testBillId = syntheticId("tbl");
  let pages: number[] = [];
  const sent: unknown[] = [];
  await pictures(page);
  await page.route(new RegExp(`/internal/api/test-bills/${testBillId}$`), (route) =>
    json(route, 200, {
      testBillId,
      source: "consented",
      state: "awaiting-check",
      coverage: COVERAGE,
      registeredAt: new Date().toISOString(),
      pages,
    }),
  );
  await page.route(
    new RegExp(`/internal/api/test-bills/${testBillId}/identifier-check$`),
    (route) => {
      sent.push(route.request().postDataJSON());
      return json(route, 200, { state: "deleted" });
    },
  );
  await page.goto(`/internal/test-set/bills/${testBillId}/identifier-check`);
  await expect(page.getByTestId("check-no-pages")).toBeVisible();
  pages = [1, 2];
  await page.reload();
  await expect(page.getByRole("img", { name: "Page 1 of 2" })).toBeVisible();
  await page.getByRole("button", { name: "Identifier found" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  expect(sent).toEqual([]);
  await page.getByRole("button", { name: "Yes, an identifier is visible" }).click();
  await expect(page.getByTestId("check-done")).toContainText("The bill's pages were deleted.");
  expect(sent).toEqual([{ outcome: "identifier-found" }]);
  expect(await violations(page)).toEqual([]);
});

/** The label page's reads and draft store, answered by the test like the server would. */
async function labelServer(
  target: Page | BrowserContext,
  testBillId: string,
  options: { labels?: (route: Route) => Promise<void> } = {},
) {
  const state = {
    revision: 0,
    draft: undefined as unknown,
    savedAt: undefined as string | undefined,
    puts: 0,
    deletes: 0,
  };
  await pictures(target);
  await target.route(new RegExp(`/internal/api/test-bills/${testBillId}/labelling$`), (route) =>
    json(route, 200, { testBillId, coverage: COVERAGE, pages: [1], otherSubmitted: true }),
  );
  await target.route(new RegExp(`/internal/api/test-bills/${testBillId}/label-draft$`), (route) => {
    const method = route.request().method();
    if (method === "GET") {
      return json(route, 200, {
        revision: state.revision,
        ...(state.draft ? { draft: state.draft, savedAt: state.savedAt } : {}),
      });
    }
    if (method === "DELETE") {
      state.deletes += 1;
      state.revision = 0;
      state.draft = undefined;
      return json(route, 204);
    }
    state.puts += 1;
    const body = route.request().postDataJSON() as { revision: number; draft: unknown };
    // The server's rule (CN-IU3): a save replaces only the revision it read.
    if (body.revision !== state.revision) return json(route, 409, { code: "DRAFT_STALE" });
    state.revision += 1;
    state.draft = body.draft;
    state.savedAt = new Date().toISOString();
    return json(route, 200, { revision: state.revision, savedAt: state.savedAt });
  });
  if (options.labels) {
    await target.route(
      new RegExp(`/internal/api/test-bills/${testBillId}/labels$`),
      options.labels,
    );
  }
  return state;
}

test("the draft is saved each minute and the form reopens from it (S8)", async ({ page }) => {
  await signIn(page, ADMIN);
  const testBillId = syntheticId("tbl");
  const server = await labelServer(page, testBillId);
  await page.clock.install();
  await page.goto(`/internal/test-set/bills/${testBillId}/label`);
  await expect(page.getByTestId("label-other")).toContainText("The other person has submitted");
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Field").fill("amount");
  await page.getByLabel("Text as written").fill("1,25,000.00");
  await page.clock.runFor(60_000);
  await expect(page.getByTestId("draft-status")).toHaveAttribute("data-state", "saved");
  await page.getByLabel("Text as written").fill("1,25,500.00");
  await page.clock.runFor(60_000);
  await expect.poll(() => server.puts).toBe(2);
  await page.clock.runFor(5 * 60_000);
  expect(server.puts).toBe(2);
  // The laptop sleeps and the page is opened again: the form starts from the last draft.
  await page.reload();
  await expect(page.getByTestId("label-start")).toContainText("Starting from your saved draft.");
  await expect(page.getByLabel("Text as written")).toHaveValue("1,25,500.00");
  expect(await violations(page)).toEqual([]);
});

test("a save over a newer draft from another tab is refused and stops saving (S15)", async ({
  page,
  context,
}) => {
  await signIn(page, ADMIN);
  const testBillId = syntheticId("tbl");
  const server = await labelServer(context, testBillId);
  const second = await context.newPage();
  await page.clock.install();
  await second.clock.install();
  const address = `/internal/test-set/bills/${testBillId}/label`;
  await page.goto(address);
  await second.goto(address);
  // Both tabs read revision 0. The tabs of one context share one fake clock, and a tab saves
  // only when its form changed, so the second tab is changed only after the first tab's save:
  // otherwise both save in the same minute and which one wins is a race.
  await page.getByRole("button", { name: "Start from the empty template" }).click();
  await page.clock.runFor(60_000);
  await expect(page.getByTestId("draft-status")).toHaveAttribute("data-state", "saved");
  await expect.poll(() => server.puts).toBe(1);
  await second.getByRole("button", { name: "Start from the empty template" }).click();
  await second.clock.runFor(60_000);
  await expect(second.getByTestId("draft-status")).toContainText(
    "This draft was changed in another tab. Reload to see the latest draft.",
  );
  // The form is locked until the person reloads, and no further save is sent.
  await expect(second.getByLabel("Labelled bill (JSON)")).toBeDisabled();
  await second.clock.runFor(120_000);
  expect(server.puts).toBe(2);
  await expect(second.getByRole("button", { name: "Submit labels" })).toBeDisabled();
});

test("resubmitting after the other label is in links to reconciliation and discards the draft (S16)", async ({
  page,
}) => {
  await signIn(page, ADMIN);
  const testBillId = syntheticId("tbl");
  const server = await labelServer(page, testBillId, {
    labels: (route) => json(route, 409, { code: "LABELS_COMPLETE" }),
  });
  await page.goto(`/internal/test-set/bills/${testBillId}/label`);
  await page.getByRole("button", { name: "Start from the empty template" }).click();
  await page.getByRole("button", { name: "Submit labels" }).click();
  const frozen = page.getByTestId("label-frozen");
  await expect(frozen).toContainText("Both labels are in. Changes now go through reconciliation.");
  await expect(frozen.getByRole("link")).toHaveAttribute(
    "href",
    `/internal/test-set/bills/${testBillId}/reconcile`,
  );
  await expect.poll(() => server.deletes).toBe(1);
});

test("reconciling a synthetic bill shows the API's refusal text", async ({ page }) => {
  await signIn(page, ADMIN);
  const testBillId = await testBillRecord(page);
  await page.goto(`/internal/test-set/bills/${testBillId}/reconcile`);
  await expect(page.getByTestId("load-state-failed")).toBeVisible();
  expect(await violations(page)).toEqual([]);
});

test("ops withdraws a synthetic bill after confirming", async ({ page }) => {
  await signIn(page, OPS);
  const testBillId = await testBillRecord(page);
  await page.goto(`/internal/test-set/bills/${testBillId}/withdraw`);
  await expect(page.getByTestId("withdraw-list")).toBeVisible();
  await page.getByRole("button", { name: "Withdraw and delete" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Withdraw and delete" }).click();
  await expect(page.getByTestId("withdraw-done")).toContainText(
    `Bill ${testBillId} was deleted. This is recorded in the access log.`,
  );
  expect(await violations(page)).toEqual([]);
});

test("withdraw by code refuses a malformed code in the browser and an unknown code from the API", async ({
  page,
}) => {
  await signIn(page, OPS);
  await page.goto("/internal/test-set/withdrawals");
  const send = page.getByRole("button", { name: "Withdraw all bills of this consent" });
  await page.getByLabel("Reference code").fill("AB-1");
  await expect(send).toBeDisabled();
  await page.getByLabel("Reference code").fill("SYNTH9999");
  await send.click();
  await expect(
    page.getByTestId("error-summary").or(page.getByTestId("step-up-prompt")),
  ).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify({ ...window.sessionStorage }))).not.toContain(
    "SYNTH9999",
  );
});

test("the quarantine list and the coverage report draw from the API", async ({ page }) => {
  await signIn(page, OPS);
  await page.goto("/internal/test-set/quarantine");
  await expect(page.getByTestId("quarantine-empty").or(page.getByRole("table"))).toBeVisible();
  await page.goto("/internal/test-set/coverage");
  await expect(page.getByTestId("coverage-total")).toContainText("The target is 300 to 500.");
  expect(await violations(page)).toEqual([]);
});
