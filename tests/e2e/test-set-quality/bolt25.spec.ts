// The Bolt 25 routes on the production build (test-set-quality code-generation Step 38; NFR7.5,
// BR11.1): the quarantine list for ops only, never prerendered; a quarantine page answer that is
// never cached; a withdrawal answering with the backup expiry; and a withdrawal by reference code
// that reaches the unit once a recent second factor is proved. The identity provider is the local fake one; every account
// and ID is invented. `next start` runs with NODE_ENV production and the beta setting is off in
// every profile, so no beta hand-over and no consented bill can be made here (a test set-up
// decision is refused in production, NFR7.12): the beta original's walk-through, its page's
// `Content-Security-Policy: sandbox` and the by-code withdrawal's answer are covered in-process in
// tests/unit/test-set-quality/routes/bolt25.test.ts. The withdrawal here is of a synthetic bill.
import { expect, test, type Page } from "@playwright/test";
import { CLIENT_ADDRESS_HEADER, FAKE_PROVIDER } from "../../../playwright.config";

const OPS = "synthetic-e2e-ops";
const SUPPORT = "synthetic-e2e-support";

async function ownAddress(page: Page) {
  const n = Math.floor(Math.random() * 250) + 1;
  const m = Math.floor(Math.random() * 250) + 1;
  await page.context().setExtraHTTPHeaders({ [CLIENT_ADDRESS_HEADER]: `198.19.${n}.${m}` });
}

async function signIn(page: Page, subject: string) {
  const set = await page.request.post(`${FAKE_PROVIDER}/_control`, {
    data: { subject, amr: ["pwd", "mfa"], authAgeSeconds: 5 },
  });
  expect(set.ok()).toBe(true);
  await page.goto("/internal/api/auth/sign-in?returnTo=/internal");
  expect(new URL(page.url()).pathname).toBe("/internal");
}

/** A made-up ID with the given prefix, new on every run so the two projects never collide. */
function syntheticId(prefix: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const pick = () => alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${prefix}_${Array.from({ length: 22 }, pick).join("")}`;
}

/** A made-up answer-key fingerprint: 64 hex digits. */
function fingerprint(): string {
  return Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

const COVERAGE = {
  documentFormat: "pdf",
  captureQuality: "digital",
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  hasDischargeSummary: true,
};

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

test("the quarantine list is refused signed out and was not prerendered", async ({ page }) => {
  const answer = await page.request.get("/internal/api/quarantine");
  expect(answer.status()).toBe(401);
  expect(await answer.json()).toMatchObject({ code: "NOT_SIGNED_IN" });
  expect(answer.headers()["x-nextjs-cache"]).toBeUndefined();
  expect(answer.headers()["cache-control"]).toBe("no-store");
});

test("the quarantine list answers ops and refuses support", async ({ page }) => {
  await signIn(page, SUPPORT);
  const refused = await page.request.get("/internal/api/quarantine");
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "ROLE_DENIED" });
  await signIn(page, OPS);
  const listed = await page.request.get("/internal/api/quarantine");
  expect(listed.status()).toBe(200);
  expect(await listed.json()).toEqual({ bills: [] });
  expect(listed.headers()["cache-control"]).toBe("no-store");
  expect(listed.headers()["x-nextjs-cache"]).toBeUndefined();
});

test("a quarantine page answer is never cached, and refused to support", async ({ page }) => {
  const path = `/internal/api/quarantine/${syntheticId("tbl")}/pages/1`;
  await signIn(page, SUPPORT);
  const refused = await page.request.get(path);
  expect(refused.status()).toBe(403);
  expect(refused.headers()["cache-control"]).toBe("no-store");
  await signIn(page, OPS);
  const missing = await page.request.get(path);
  expect(missing.status()).toBe(404);
  expect(await missing.json()).toMatchObject({ code: "NOT_FOUND" });
  expect(missing.headers()["cache-control"]).toBe("no-store");
  expect(missing.headers()["x-content-type-options"]).toBe("nosniff");
});

test("a withdrawal answers 202 with the backup expiry; a cross-site one is refused", async ({
  page,
}) => {
  await signIn(page, OPS);
  const origin = new URL(page.url()).origin;
  const testBillId = syntheticId("tbl");
  const registered = await page.request.post("/internal/api/test-bills", {
    headers: { Origin: origin },
    data: {
      source: "synthetic",
      testBillId,
      coverage: COVERAGE,
      answerKey: { fingerprint: fingerprint(), generatorVersion: "accuracy-gen-1" },
    },
  });
  expect(registered.status()).toBe(201);
  const path = `/internal/api/test-bills/${testBillId}/withdrawal`;
  const foreign = await page.request.post(path, {
    headers: { Origin: "https://attacker.example" },
    data: {},
  });
  expect(foreign.status()).toBe(403);
  expect(await foreign.json()).toMatchObject({ code: "ORIGIN_REJECTED" });
  const answer = await page.request.post(path, { headers: { Origin: origin }, data: {} });
  expect(answer.status()).toBe(202);
  expect(answer.headers()["cache-control"]).toBe("no-store");
  const withdrawn = (await answer.json()) as Record<string, string>;
  expect(withdrawn).toEqual({
    withdrawalId: expect.stringMatching(/^wdr_/),
    testBillId,
    backupExpiresAt: expect.any(String),
  });
  expect(Date.parse(withdrawn.backupExpiresAt)).toBeGreaterThan(Date.now());
  const read = await page.request.get(`/internal/api/test-bills/${testBillId}`);
  expect(await read.json()).toMatchObject({ state: "withdrawn" });
});

test("a withdrawal by reference code reaches the unit with a fresh second factor", async ({
  page,
}) => {
  // The sign-in proves a second factor 5 seconds ago, inside the 10-minute step-up window
  // (CN-TQ5), so the request reaches the unit, which knows no such made-up code. The stale-session
  // refusal (401 STEP_UP_REQUIRED) is covered in-process in routes/bolt25.test.ts, because the
  // provider's sign-in refuses an `auth_time` older than 5 minutes.
  await signIn(page, OPS);
  const origin = new URL(page.url()).origin;
  const answer = await page.request.post("/internal/api/withdrawals", {
    headers: { Origin: origin },
    data: { referenceCode: "SYNREF9999" },
  });
  expect(answer.status()).toBe(404);
  expect(await answer.json()).toMatchObject({ code: "NOT_FOUND" });
  expect(answer.headers()["cache-control"]).toBe("no-store");
});
