// The internal-ui record makers against the production build (code-generation Step 18; R-02), so a
// page built in a later group finds its record. Desktop only; every record is synthetic. The
// `{checkId}` maker is not run here: the skeleton library stores no check until a declaration sync,
// which needs a step-up; Group 2 (Step 20) adds that with the fake provider's step-up.
import { expect, test } from "@playwright/test";
import { adminPage } from "./helpers/session";
import { Records } from "./records";

test("each record maker makes its synthetic record once", async ({ browser, baseURL }) => {
  let opened = 0;
  const records = new Records(() => {
    opened += 1;
    return adminPage(browser, baseURL);
  });
  expect(await records.valuesFor("/internal")).toEqual({});
  expect(opened).toBe(0);
  const values = await records.valuesFor("/x/{testBillId}/{runId}/{changeId}");
  expect(values.testBillId).toMatch(/^tbl_/);
  expect(values.runId).toMatch(/^arn_/);
  expect(values.changeId).toMatch(/^chg_/);
  expect(await records.valuesFor("/x/{testBillId}")).toEqual({ testBillId: values.testBillId });
  await expect(records.valuesFor("/x/{nope}")).rejects.toThrow("{nope}");
  expect(opened).toBe(1);
});
