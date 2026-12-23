// NFR1.3 (code-generation Step 50; performance-design sections 2 and 9): the CSV check in the
// browser. A 2,000-row file of about 4 MiB is checked within 3 s with no task over 200 ms, a file of
// 250 very long rows keeps every task under 200 ms too, and a 2,001-row file is refused within 1 s.
// Timed in the page from the file input's change to the answer, with a long-task observer. Every
// row is synthetic and nothing is sent.
import { expect, test, type Page } from "@playwright/test";
import { E2E_STAFF_ACCOUNTS } from "../../e2e/internal-ui/helpers/pages";
import { ownAddress, signIn } from "../../e2e/internal-ui/helpers/session";
import { syntheticId } from "../../e2e/internal-ui/records";
import { t } from "@/text/catalogue";
import { FORMS, formOf, recordSamples, type Sample } from "./results";
import { ownerId, seedCsv } from "./seed";

const form = FORMS[formOf(process.env.INTERNAL_UI_PERF_FORM)];
const ADMIN = E2E_STAFF_ACCOUNTS.find((a) => a.subject === "synthetic-e2e-admin")!;
const FOUR_MIB = 4 * 1024 * 1024;
const ANSWER =
  '[data-testid="csv-ready"], [data-testid="csv-problems"], [data-testid="csv-refused"]';

/** Starts the in-page clock at the input's change and a long-task observer. */
async function startWatch(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __csv: { start?: number; longest: number } };
    w.__csv = { longest: 0 };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        w.__csv.longest = Math.max(w.__csv.longest, entry.duration);
      }
    }).observe({ type: "longtask", buffered: false });
    document.querySelector('[data-testid="csv-file"]')!.addEventListener(
      "change",
      () => {
        w.__csv.start = performance.now();
      },
      { capture: true, once: true },
    );
  });
}

/** Sends the file and answers the time to the answer and the longest task. */
async function check(page: Page, text: string) {
  await page.goto("/internal/rules/reference-items?list=gst-rate");
  await expect(page.getByTestId("csv-file")).toBeVisible();
  await startWatch(page);
  await page.getByTestId("csv-file").setInputFiles({
    name: "synthetic.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(text),
  });
  await expect(page.locator(ANSWER).first()).toBeVisible({ timeout: 60_000 });
  const timing = await page.evaluate(() => {
    const w = window as unknown as { __csv: { start?: number; longest: number } };
    return { ms: performance.now() - (w.__csv.start ?? 0), longest: w.__csv.longest };
  });
  // A 4 MiB file of valid rows makes a change-set body over the 4 MiB route limit, so after every
  // row is checked the honest answer is "too large to send at once": that is still a full check.
  const refusedText = (await page.getByTestId("csv-refused").count())
    ? await page.getByTestId("csv-refused").innerText()
    : "";
  const answer = (await page.getByTestId("csv-ready").count())
    ? "ready"
    : (await page.getByTestId("csv-problems").count())
      ? "problems"
      : refusedText === t("internal.csv.body-too-big")
        ? "checked, body too large"
        : "refused";
  return { ...timing, answer };
}

test("a 2,000-row 4 MiB file and a 250-long-row file are checked in time", async ({ page }) => {
  test.setTimeout(20 * 60 * 1000);
  await ownAddress(page);
  await signIn(page, ADMIN);
  const owner = await ownerId(page);
  const prefix = `perf-csv-${syntheticId("x").slice(2, 10).toLowerCase()}`;
  const big = seedCsv(owner, prefix, 2000, FOUR_MIB - 4096);
  const longRows = seedCsv(owner, `${prefix}-l`, 250, FOUR_MIB - 4096);
  const samples: Sample[] = [];
  for (let run = 0; run < form.runs; run += 1) {
    const full = await check(page, big);
    // The whole file must be read and checked, not refused at the door.
    expect(full.answer, "the 2,000-row file is checked, not refused").not.toBe("refused");
    samples.push({ id: "csv-check", value: full.ms, label: `2,000 rows, ${full.answer}` });
    samples.push({ id: "csv-longest-task", value: full.longest, label: "2,000 rows" });
    const long = await check(page, longRows);
    expect(long.answer, "the 250-long-row file is checked, not refused").not.toBe("refused");
    samples.push({ id: "csv-longest-task", value: long.longest, label: "250 long rows" });
  }
  recordSamples(samples);
});

test("a 2,001-row file is refused in time", async ({ page }) => {
  test.setTimeout(10 * 60 * 1000);
  await ownAddress(page);
  await signIn(page, ADMIN);
  const owner = await ownerId(page);
  const tooMany = seedCsv(owner, "perf-rows", 2001, 2001 * 160);
  const samples: Sample[] = [];
  for (let run = 0; run < form.runs; run += 1) {
    const refused = await check(page, tooMany);
    await expect(page.getByTestId("csv-refused")).toBeVisible();
    samples.push({ id: "csv-refused", value: refused.ms, label: "2,001 rows" });
  }
  recordSamples(samples);
});
