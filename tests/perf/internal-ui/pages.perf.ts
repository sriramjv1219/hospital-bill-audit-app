// NFR1.1 and NFR1.2 (code-generation Step 50; performance-design sections 1 and 9): every internal
// page's frame and data, timed by the browser from the start of its navigation, at the seeded
// synthetic sizes. The frame is the page's heading; the data is the page's own content (the same
// marker as its end-to-end happy path) with no "Loading" left. Every record is synthetic.
import { expect, test } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import {
  accountFor,
  builtPages,
  CLASSIFIER_EXEMPT,
  PAGE_CONTENT,
} from "../../e2e/internal-ui/helpers/pages";
import { adminPage, ownAddress, signIn } from "../../e2e/internal-ui/helpers/session";
import { Records } from "../../e2e/internal-ui/records";
import { marksOf, watchMarks } from "./marks";
import { FORMS, formOf, recordSamples, type Sample } from "./results";
import { seedBills, seedList } from "./seed";

const form = FORMS[formOf(process.env.INTERNAL_UI_PERF_FORM)];

test.describe.configure({ mode: "serial" });

let records: Records | undefined;

test("seed the synthetic sizes", async ({ browser, baseURL }) => {
  test.setTimeout(30 * 60 * 1000);
  await seedBills(browser, baseURL, form.bills);
  const maker = await adminPage(browser, baseURL);
  await seedList(maker, form.items);
  await maker.context().close();
});

for (const pattern of builtPages().filter((p) => !CLASSIFIER_EXEMPT.has(p))) {
  test(`${pattern}: frame and data`, async ({ page, browser, baseURL }) => {
    test.setTimeout(10 * 60 * 1000);
    records ??= new Records(() => adminPage(browser, baseURL));
    await ownAddress(page);
    const account = accountFor(pattern);
    if (account) await signIn(page, account);
    const address = pathOf(pattern, await records.valuesFor(pattern));
    const content = `[data-testid="${PAGE_CONTENT[pattern]!}"]`;
    await watchMarks(page, [
      { name: "frame", selector: "main h1" },
      { name: "data", selector: content, unless: '[data-testid="load-state-loading"]' },
    ]);
    const samples: Sample[] = [];
    for (let run = 0; run < form.runs; run += 1) {
      await page.goto(address);
      await expect(page.locator(content).first()).toBeVisible();
      await expect(page.getByTestId("load-state-loading")).toHaveCount(0);
      const marks = await marksOf(page);
      expect(marks.frame, `${pattern}: the frame mark`).toBeDefined();
      expect(marks.data, `${pattern}: the data mark`).toBeDefined();
      samples.push({ id: "page-frame", value: marks.frame!, label: pattern });
      samples.push({ id: "page-data", value: marks.data!, label: pattern });
    }
    recordSamples(samples);
  });
}
