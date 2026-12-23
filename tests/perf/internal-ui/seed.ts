// The synthetic data of the internal-ui speed job (code-generation Step 50; performance-design
// section 9), made through the C2 API on the end-to-end server only: test bills, a reference list
// and a change of many edits. Every value is invented and every source names SYNTHETIC. The API
// allows 120 calls a minute per staff session, so the bills are spread over several sessions and
// paced under that limit.
import { expect, type Browser, type Page } from "@playwright/test";
import { adminPage } from "../../e2e/internal-ui/helpers/session";
import { stepUp, syntheticId, testBillRecord } from "../../e2e/internal-ui/records";

const SYNTHETIC = "SYNTHETIC - NOT REAL DATA";
/** Calls per session per minute the seed keeps under (the limit is 120). */
const CALLS_PER_MINUTE = 100;

const origin = (page: Page) => ({ Origin: new URL(page.url()).origin });

/** `count` synthetic test bills, over up to four sessions, each paced under the limit. */
export async function seedBills(browser: Browser, baseURL: string | undefined, count: number) {
  const sessions = Math.min(4, Math.max(1, Math.ceil(count / CALLS_PER_MINUTE)));
  const share = Math.ceil(count / sessions);
  await Promise.all(
    Array.from({ length: sessions }, async (_, s) => {
      const page = await adminPage(browser, baseURL);
      const mine = Math.min(share, count - s * share);
      let started = Date.now();
      for (let i = 0; i < mine; i += 1) {
        if (i > 0 && i % CALLS_PER_MINUTE === 0) {
          const wait = 61_000 - (Date.now() - started);
          if (wait > 0) await page.waitForTimeout(wait);
          started = Date.now();
        }
        await testBillRecord(page);
      }
      await page.context().close();
    }),
  );
}

/** The admin's staff ID, read from the accounts list. */
async function ownerId(page: Page): Promise<string> {
  const listed = await page.request.get("/internal/api/accounts");
  const { rows } = (await listed.json()) as { rows: { accountId: string; displayName: string }[] };
  return rows.find((r) => r.displayName === "Synthetic E2E Admin")!.accountId;
}

/** One proposed change of `edits` synthetic GST-rate items; answers its ID and the item prefix. */
export async function seedChange(page: Page, edits: number) {
  const owner = await ownerId(page);
  const prefix = `perf-${syntheticId("x").slice(2, 10).toLowerCase()}`;
  const answer = await page.request.post("/internal/api/rules/changes", {
    headers: origin(page),
    data: {
      why: "Synthetic speed-job change.",
      source: SYNTHETIC,
      edits: Array.from({ length: edits }, (_, i) => ({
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
  expect(answer.status(), await answer.text()).toBe(202);
  return { changeId: ((await answer.json()) as { changeId: string }).changeId, prefix, owner };
}

/** A change of `items` items, approved by its proposer, so the list holds that many items. */
export async function seedList(page: Page, items: number) {
  const { changeId } = await seedChange(page, items);
  await stepUp(page);
  const approved = await page.request.post(`/internal/api/rules/changes/${changeId}/approve`, {
    headers: origin(page),
    data: { selfApprovalReason: "Synthetic speed-job list." },
  });
  expect(approved.status(), await approved.text()).toBe(200);
}

/** A CSV of `rows` synthetic price rows for `gst-rate`, padded towards `bytes` with a long source. */
export function seedCsv(owner: string, prefix: string, rows: number, bytes: number): string {
  const header =
    "itemKey,operation,beforeRevision,endOn,rate,source,effectiveFrom,owner,reviewDate";
  const plain = `${SYNTHETIC} `;
  const pad = Math.max(0, Math.floor((bytes - header.length) / rows) - 120);
  const source = (plain + "x".repeat(pad)).slice(0, Math.max(plain.length, pad));
  const lines = Array.from(
    { length: rows },
    (_, i) => `${prefix}-${i},add,,,0.05,${source},01/01/2026,${owner},01/01/2027`,
  );
  return [header, ...lines].join("\n");
}

export { ownerId };
