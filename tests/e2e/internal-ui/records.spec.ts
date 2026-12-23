// The internal-ui record makers against the production build (code-generation Step 18; R-02), so a
// page built in a later group finds its record. Desktop only; every record is synthetic. The
// `{checkId}` maker runs the declaration sync as the admin account, stepping up through the fake
// provider (D4 item 1).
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
  const values = await records.valuesFor("/x/{testBillId}/{runId}/{changeId}/{checkId}");
  expect(values.checkId).toMatch(/^chk_/);
  expect(values.testBillId).toMatch(/^tbl_/);
  expect(values.runId).toMatch(/^arn_/);
  expect(values.changeId).toMatch(/^chg_/);
  expect(await records.valuesFor("/x/{testBillId}")).toEqual({ testBillId: values.testBillId });
  await expect(records.valuesFor("/x/{nope}")).rejects.toThrow("{nope}");
  expect(opened).toBe(1);
});
