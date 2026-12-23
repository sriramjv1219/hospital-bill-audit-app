// NFR1.4 (code-generation Step 50; performance-design sections 3 and 9): the label form of a 60-page
// bill with 1,500 lines, drawn from its draft within 2 s, and each keystroke painted within 100 ms
// (interaction to next paint, from the browser's event timing). A consented bill with pages needs a
// residency decision, so the bill's reads and its draft are answered by the test with `page.route`,
// as in the Group 3 end-to-end tests; the page, its form and its reducer are the real ones. Every
// line is synthetic.
import { expect, test, type Route } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "../../e2e/internal-ui/helpers/pages";
import { ownAddress, signIn } from "../../e2e/internal-ui/helpers/session";
import { syntheticId } from "../../e2e/internal-ui/records";
import { marksOf, watchMarks } from "./marks";
import { FORMS, formOf, recordSamples, type Sample } from "./results";

const form = FORMS[formOf(process.env.INTERNAL_UI_PERF_FORM)];
const ADMIN = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-admin")!;
const PAGES = 60;
const LINES_PER_PAGE = 25;
const KEYSTROKES = 20;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const COVERAGE = {
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  documentFormat: "pdf",
  captureQuality: "digital",
  hasDischargeSummary: true,
};

const json = (route: Route, status: number, body?: unknown) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
    body: body === undefined ? "" : JSON.stringify(body),
  });

/** A made-up draft of 60 pages of 25 lines, each with two cells. */
function bigDraft() {
  return {
    schemaVersion: 1,
    labelledBill: {},
    pageLines: Array.from({ length: PAGES }, (_, p) => ({
      pageNumber: p + 1,
      lines: Array.from({ length: LINES_PER_PAGE }, (_, l) => ({
        cells: [
          { field: "description", text: `Synthetic item ${p + 1}-${l + 1}` },
          { field: "amount", text: `${(p + 1) * 100 + l}.00` },
        ],
        features: [],
      })),
    })),
    issueLabels: [],
  };
}

test("the 1,500-line label form opens from its draft and each keystroke paints in time", async ({
  page,
}) => {
  test.setTimeout(20 * 60 * 1000);
  await ownAddress(page);
  await signIn(page, ADMIN);
  const testBillId = syntheticId("tbl");
  const pages = Array.from({ length: PAGES }, (_, i) => i + 1);
  const draft = bigDraft();
  await page.route(/\/internal\/api\/test-bills\/[^/]+\/pages\/\d+$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      headers: { "cache-control": "no-store" },
      body: PNG,
    }),
  );
  await page.route(new RegExp(`/internal/api/test-bills/${testBillId}/labelling$`), (route) =>
    json(route, 200, { testBillId, coverage: COVERAGE, pages, otherSubmitted: false }),
  );
  await page.route(new RegExp(`/internal/api/test-bills/${testBillId}/label-draft$`), (route) =>
    route.request().method() === "GET"
      ? json(route, 200, { revision: 1, draft, savedAt: new Date().toISOString() })
      : json(route, 200, { revision: 2, savedAt: new Date().toISOString() }),
  );
  await watchMarks(page, [{ name: "open", selector: '[data-testid="label-line"]' }]);
  const samples: Sample[] = [];
  for (let run = 0; run < form.runs; run += 1) {
    await page.goto(`/internal/test-set/bills/${testBillId}/label`);
    await expect(page.getByTestId("label-line")).toHaveCount(LINES_PER_PAGE, { timeout: 30_000 });
    const marks = await marksOf(page);
    samples.push({ id: "label-open", value: marks.open!, label: "60 pages, 1,500 lines" });
    // Event timing: the longest event of each keystroke's interaction is its paint delay.
    await page.evaluate(() => {
      const w = window as unknown as { __inp: Map<number, number> };
      w.__inp = new Map();
      new PerformanceObserver((list) => {
        // `interactionId` is in Chromium's event timing but not yet in the DOM types.
        for (const e of list.getEntries() as (PerformanceEntry & { interactionId?: number })[]) {
          const id = e.interactionId;
          if (!id || !e.name.startsWith("key")) continue;
          w.__inp.set(id, Math.max(w.__inp.get(id) ?? 0, e.duration));
        }
      }).observe({
        type: "event",
        durationThreshold: 16,
        buffered: true,
      } as PerformanceObserverInit);
    });
    const field = page.getByLabel("Text as written").first();
    await field.click();
    await field.press("End");
    for (let k = 0; k < KEYSTROKES; k += 1) await field.press(String(k % 10));
    await page.waitForTimeout(500);
    const durations = await page.evaluate(() => [
      ...(window as unknown as { __inp: Map<number, number> }).__inp.values(),
    ]);
    // Interactions faster than the 16 ms threshold are not reported: they count as 16 ms.
    const reported = durations.slice(0, KEYSTROKES);
    for (let k = 0; k < KEYSTROKES; k += 1) {
      samples.push({ id: "label-keystroke", value: reported[k] ?? 16, label: "line 1 text" });
    }
  }
  recordSamples(samples);
});
