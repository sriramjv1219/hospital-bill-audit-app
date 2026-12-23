// NFR1.6 (code-generation Step 50; performance-design sections 5 and 9): the export page reads the
// export's state every 10 s only while it is building and the page is visible, and never again once
// it is ready. Measured on a fake clock. An export cannot be started on the end-to-end server (no
// residency decision is in force), so `GET exports/{id}` is answered by the test; the page and its
// poller are the real ones. The figure is the count of reads outside the rule (target 0).
import { expect, test, type Route } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "../../e2e/internal-ui/helpers/pages";
import { ownAddress, signIn } from "../../e2e/internal-ui/helpers/session";
import { syntheticId } from "../../e2e/internal-ui/records";
import { FORMS, formOf, recordSamples, type Sample } from "./results";

const form = FORMS[formOf(process.env.INTERNAL_UI_PERF_FORM)];
const ADMIN = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-admin")!;

const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
    body: JSON.stringify(body),
  });

test("the export state is read every 10 s only while building and visible", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(10 * 60 * 1000);
  const samples: Sample[] = [];
  for (let run = 0; run < form.runs; run += 1) {
    // A fresh context per run: its fake clock starts at the run, with nothing left from the last.
    const context = await browser.newContext(baseURL ? { baseURL } : {});
    const page = await context.newPage();
    await ownAddress(page);
    await signIn(page, ADMIN);
    await page.clock.install();
    const exportId = syntheticId("exp");
    let state = "building";
    let reads = 0;
    await page.route(new RegExp(`/internal/api/exports/${exportId}$`), (route) => {
      reads += 1;
      return json(route, {
        exportId,
        state,
        bills: 1,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        partsServed: [],
        ...(state === "ready" ? { sizeBytes: 1024, partCount: 1, sha256: "0".repeat(64) } : {}),
      });
    });
    await page.goto("/internal/quality/exports");
    await page.getByTestId("export-open-id").fill(exportId);
    await page.getByRole("button", { name: "Open the export" }).click();
    await expect(page.getByTestId("export-state")).toBeVisible();
    await expect.poll(() => reads).toBe(1);
    // Visible and building: one read per 10 s. Each read is a real request, and the next timer is
    // set only once it is answered, so the clock moves 10 s at a time.
    // A read is counted when it is sent; the page sets its next timer once the answer is drawn,
    // so the test lets that happen (real time, not the fake clock) before moving the clock again.
    await page.waitForTimeout(200);
    for (let tick = 1; tick <= 6; tick += 1) {
      await page.clock.runFor(10_000);
      await expect.poll(() => reads).toBe(1 + tick);
      await page.waitForTimeout(200);
    }
    const visibleReads = reads;
    // Hidden: no read at all.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    for (let tick = 0; tick < 6; tick += 1) await page.clock.runFor(10_000);
    await page.waitForTimeout(200);
    const hiddenReads = reads - visibleReads;
    // Visible again, then ready: the poll stops for good.
    state = "ready";
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(200);
    await page.clock.runFor(10_000);
    await expect.poll(() => reads).toBe(visibleReads + hiddenReads + 1);
    await page.waitForTimeout(200);
    const atReady = reads;
    for (let tick = 0; tick < 12; tick += 1) await page.clock.runFor(10_000);
    await page.waitForTimeout(200);
    const afterReady = reads - atReady;
    const wrong = hiddenReads + afterReady + Math.abs(visibleReads - 7);
    samples.push({ id: "poll-wrong-reads", value: wrong, label: `run ${run + 1}` });
    await context.close();
  }
  recordSamples(samples);
});
