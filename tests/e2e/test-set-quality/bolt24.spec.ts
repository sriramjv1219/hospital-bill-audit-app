// The Bolt 24 routes on the production build (test-set-quality code-generation Step 24; NFR7.5,
// NFR7.14): health, a signed-out GET that is never prerendered, a cross-site POST, and a signed-in
// ops account registering a synthetic bill and reading it back. The identity provider is the local
// fake one; every account, ID and fingerprint is invented. `next start` runs with NODE_ENV
// production, where the test set-up residency decision is refused (NFR7.12), so no consented bill
// and no page upload is made here; those paths are covered in-process (tests/unit/test-set-quality).
import { expect, test, type Page } from "@playwright/test";
import { CLIENT_ADDRESS_HEADER, FAKE_PROVIDER } from "../../../playwright.config";

const OPS = "synthetic-e2e-ops";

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

/** A made-up test-bill ID, new on every run so the two projects never collide. */
function syntheticId(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const pick = () => alphabet[Math.floor(Math.random() * alphabet.length)];
  return `tbl_${Array.from({ length: 22 }, pick).join("")}`;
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

test("the test-set health route answers ok with no-store and no session", async ({ page }) => {
  const answer = await page.request.get("/internal/api/test-set/health");
  expect(answer.status()).toBe(200);
  expect(await answer.json()).toEqual({ status: "ok" });
  expect(answer.headers()["cache-control"]).toBe("no-store");
});

test("a signed-out test-set GET is refused and was not prerendered", async ({ page }) => {
  for (const path of ["/internal/api/test-bills", "/internal/api/test-bills/coverage"]) {
    const answer = await page.request.get(path);
    expect(answer.status()).toBe(401);
    expect(await answer.json()).toMatchObject({ code: "NOT_SIGNED_IN" });
    expect(answer.headers()["x-nextjs-cache"]).toBeUndefined();
    expect(answer.headers()["cache-control"]).toBe("no-store");
  }
});

test("a cross-site POST to the register is refused", async ({ page }) => {
  await signIn(page, OPS);
  const answer = await page.request.post("/internal/api/test-bills", {
    headers: { Origin: "https://attacker.example" },
    data: { source: "synthetic" },
  });
  expect(answer.status()).toBe(403);
  expect(await answer.json()).toMatchObject({ code: "ORIGIN_REJECTED" });
});

test("a signed-in ops account registers a synthetic bill and reads it back", async ({ page }) => {
  await signIn(page, OPS);
  const origin = new URL(page.url()).origin;
  const testBillId = syntheticId();
  const registered = await page.request.post("/internal/api/test-bills", {
    headers: { Origin: origin },
    data: {
      source: "synthetic",
      testBillId,
      coverage: COVERAGE,
      answerKey: {
        fingerprint: fingerprint(),
        generatorVersion: "accuracy-gen-1",
      },
    },
  });
  expect(registered.status()).toBe(201);
  expect(await registered.json()).toEqual({ testBillId });
  const read = await page.request.get(`/internal/api/test-bills/${testBillId}`);
  expect(read.status()).toBe(200);
  expect(await read.json()).toMatchObject({
    testBillId,
    source: "synthetic",
    state: "in-set",
    pages: [],
  });
  expect(read.headers()["cache-control"]).toBe("no-store");
  const decision = await page.request.get("/internal/api/residency-decision");
  expect(await decision.json()).toEqual({ inForce: false });
});

test("the residency decision POST is refused cross-site and to support, and records nothing", async ({
  page,
}) => {
  // The decision is never recorded on the shared production build: one in force would change the
  // other end-to-end checks (the export start refused without one). Recording with a fresh second
  // factor, and STEP_UP_REQUIRED for a stale one (CN-TQ5), run in-process in routes/bolt24.test.ts.
  const decision = {
    decidedOn: "2026-12-14",
    summary: "made-up residency decision",
    whereRecorded: "synthetic register",
  };
  await signIn(page, "synthetic-e2e-support");
  const origin = new URL(page.url()).origin;
  const denied = await page.request.post("/internal/api/residency-decision", {
    headers: { Origin: origin },
    data: decision,
  });
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ code: "ROLE_DENIED" });
  await signIn(page, OPS);
  const foreign = await page.request.post("/internal/api/residency-decision", {
    headers: { Origin: "https://attacker.example" },
    data: decision,
  });
  expect(foreign.status()).toBe(403);
  expect(await foreign.json()).toMatchObject({ code: "ORIGIN_REJECTED" });
  expect(foreign.headers()["cache-control"]).toBe("no-store");
  const read = await page.request.get("/internal/api/residency-decision");
  expect(await read.json()).toEqual({ inForce: false });
});
